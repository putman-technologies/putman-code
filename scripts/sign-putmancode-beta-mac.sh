#!/bin/bash
# Sign a staged Apple silicon beta on the release Mac with Developer ID, have Apple notarize it,
# then package the exact stapled bytes for Squirrel and a notarized disk image for fresh installs.
set -euo pipefail
: "${PUTMANCODE_MAC_SIGNING_ID:?Set the SHA-1 of the Developer ID Application identity in Keychain}"
: "${PUTMANCODE_APPLE_TEAM_ID:?Set the Apple Developer Team ID of that identity}"
input=${1:?Pass the GitHub build ZIP}
output=${2:?Pass the release directory}
version=${3:?Pass the expected version, a beta (1.0.0-beta.37) or a stable release (1.0.0)}
fail() {
  echo "sign-putmancode-beta-mac: $*" >&2
  exit 1
}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$ ]] || fail "'$version' is not a beta or stable version"
[[ "$PUTMANCODE_MAC_SIGNING_ID" =~ ^[[:xdigit:]]{40}$ ]] || fail "PUTMANCODE_MAC_SIGNING_ID is not a SHA-1"
[[ "$PUTMANCODE_APPLE_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || fail "PUTMANCODE_APPLE_TEAM_ID is not a Team ID"
# Notarization signs in with an App Store Connect API key file, or else a notarytool keychain
# profile. Prefer the key: notarytool keeps profiles in the Local Items keychain, which macOS
# closes while the screen is locked, so a profile fails on a locked Mac as if it were missing.
if [[ -n "${PUTMANCODE_NOTARY_KEY:-}" ]]; then
  : "${PUTMANCODE_NOTARY_ISSUER:?Set the App Store Connect issuer ID of PUTMANCODE_NOTARY_KEY}"
  [[ -f "$PUTMANCODE_NOTARY_KEY" && -r "$PUTMANCODE_NOTARY_KEY" ]] || fail "cannot read PUTMANCODE_NOTARY_KEY"
  key_name=$(basename "$PUTMANCODE_NOTARY_KEY")
  # Apple names the downloaded key AuthKey_<key ID>.p8.
  key_id=${PUTMANCODE_NOTARY_KEY_ID:-}
  if [[ -z "$key_id" && "$key_name" =~ ^AuthKey_([A-Z0-9]+)\.p8$ ]]; then key_id=${BASH_REMATCH[1]}; fi
  [[ "$key_id" =~ ^[A-Z0-9]{10}$ ]] || fail "set PUTMANCODE_NOTARY_KEY_ID, or keep the key's AuthKey_<key ID>.p8 name"
  notary_auth=(--key "$PUTMANCODE_NOTARY_KEY" --key-id "$key_id" --issuer "$PUTMANCODE_NOTARY_ISSUER")
elif [[ -n "${PUTMANCODE_NOTARY_PROFILE:-}" ]]; then
  notary_auth=(--keychain-profile "$PUTMANCODE_NOTARY_PROFILE")
else
  fail "set PUTMANCODE_NOTARY_KEY and PUTMANCODE_NOTARY_ISSUER (or PUTMANCODE_NOTARY_PROFILE) for notarization"
fi
# Check the credentials before minutes of signing, not after.
xcrun notarytool history "${notary_auth[@]}" --output-format json >/dev/null ||
  fail "notarytool cannot sign in with these credentials (a keychain profile needs the screen unlocked)"
root=$(cd "$(dirname "$0")/.." && pwd)
entitlements="$root/apps/desktop/resources/entitlements.mac.plist"
[[ -f "$entitlements" ]] || fail "missing $entitlements"
security find-identity -v -p codesigning |
  grep -F "$PUTMANCODE_MAC_SIGNING_ID" | grep -F "Developer ID Application:" |
  grep -F "($PUTMANCODE_APPLE_TEAM_ID)" >/dev/null ||
  fail "no valid Developer ID Application identity $PUTMANCODE_MAC_SIGNING_ID for team $PUTMANCODE_APPLE_TEAM_ID"
mkdir -p "$output"
output=$(cd "$output" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ditto -x -k "$input" "$work/stage"
# Stoke kept PutmanCode's bundle identifier, so Squirrel still updates 1.x installs in place.
app="$work/stage/Stoke.app"
[[ -d "$app" ]] || fail "the build ZIP has no Stoke.app"
plist="$app/Contents/Info.plist"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")" == "$version" ]] || fail "app version is not $version"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")" == com.putmantechnologies.putmancode ]] || fail "app is not com.putmantechnologies.putmancode"

# Without this feed the app could never update again. Signing seals it in.
grep -Eq "^url: '?https://downloads\.putmantech\.com/stoke'?$" "$app/Contents/Resources/app-update.yml" ||
  fail "the app's update feed is not https://downloads.putmantech.com/stoke"

# Every nested binary, inside out, with the hardened runtime and a secure timestamp: notarization
# refuses anything less.
node - "$root/scripts/package.json" "$app" "$PUTMANCODE_MAC_SIGNING_ID" "$entitlements" <<'NODE'
const {createRequire} = require('node:module');
const {pathToFileURL} = require('node:url');
const [, , from, app, identity, entitlements] = process.argv;
import(pathToFileURL(createRequire(from).resolve('@electron/osx-sign')).href)
  .then(({sign}) => sign({
    app,
    identity,
    platform: 'darwin',
    type: 'distribution',
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    batchCodesignCalls: true,
    optionsForFile: () => ({hardenedRuntime: true, entitlements}),
  }))
  .catch((error) => { console.error(error); process.exitCode = 1; });
NODE
# Squirrel accepts an update only if it meets the running app's designated requirement, which
# names the team rather than one certificate, so renewing the certificate keeps updates working.
requirement="identifier \"com.putmantechnologies.putmancode\" and anchor apple generic and certificate leaf[subject.OU] = \"$PUTMANCODE_APPLE_TEAM_ID\""
codesign --verify --strict --deep -R="$requirement" "$app"
details=$(codesign -dvv "$app" 2>&1)
grep -Fx "TeamIdentifier=$PUTMANCODE_APPLE_TEAM_ID" <<<"$details" >/dev/null || fail "app is not signed by team $PUTMANCODE_APPLE_TEAM_ID"
grep -E '^CodeDirectory .*flags=0x[[:xdigit:]]+\([^)]*runtime' <<<"$details" >/dev/null || fail "app lacks the hardened runtime"
grep -E '^Timestamp=' <<<"$details" >/dev/null || fail "app lacks a secure timestamp"
# Compiled code needs the JIT entitlement under the hardened runtime, also when the app runs
# itself as Node for its server; a wasm module that returns 42 needs executable memory.
ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")" -e '
const bytes = new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,127,3,2,1,0,7,7,1,3,102,111,111,0,0,10,6,1,4,0,65,42,11]);
if (new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.foo() !== 42) process.exit(1);
' || fail "the signed app cannot compile code under the hardened runtime"

notarize() {
  local submission id="" status=""
  submission=$(xcrun notarytool submit "$1" "${notary_auth[@]}" --wait --timeout 1h --output-format json) || true
  read -r id status < <(python3 -c 'import json,sys; r=json.loads(sys.argv[1]); print(r.get("id",""), r.get("status",""))' "$submission" 2>/dev/null) || true
  echo "notarytool: $(basename "$1") ${id:-(no id)} ${status:-(no status)}"
  if [[ "$status" != Accepted ]]; then
    if [[ -n "$id" ]]; then xcrun notarytool log "$id" "${notary_auth[@]}" >&2 || true; fi
    fail "Apple did not accept $(basename "$1"): ${submission:-no answer from notarytool}"
  fi
}

ditto -c -k --keepParent "$app" "$work/notarize.zip"
notarize "$work/notarize.zip"
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute -vv "$app" 2>&1 | grep -F "source=Notarized Developer ID" >/dev/null || fail "Gatekeeper does not accept the app"

zip="$output/Stoke-$version-arm64.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"
# Use the same block map format as electron-builder's other desktop targets.
node - "$root/apps/desktop/package.json" "$zip" <<'NODE'
const {createRequire} = require('node:module');
const pkg = createRequire(process.argv[2]);
const builder = createRequire(pkg.resolve('electron-builder/package.json'));
const {buildBlockMap} = builder('app-builder-lib/out/targets/blockmap/blockmap.js');
buildBlockMap(process.argv[3], 'gzip', process.argv[3]+'.blockmap').catch(e => { console.error(e); process.exitCode=1; });
NODE
python3 - "$zip" "$version" <<'PY'
from pathlib import Path
from datetime import datetime, timezone
import sys, hashlib, base64, json
archive=Path(sys.argv[1])
digest=hashlib.sha512()
with archive.open('rb') as stream:
    for chunk in iter(lambda: stream.read(1<<20), b''):
        digest.update(chunk)
checksum=base64.b64encode(digest.digest()).decode()
manifest=dict(version=sys.argv[2],files=[dict(url=archive.name,sha512=checksum,size=archive.stat().st_size)],
              path=archive.name,sha512=checksum,releaseDate=datetime.now(timezone.utc).isoformat())
text=json.dumps(manifest,indent=2)+'\n'
# Beta installs read beta-mac.yml. A stable release also writes latest-mac.yml, and keeps a
# beta-mac.yml copy so installs still on a beta find it without the updater's fallback.
names=['beta-mac.yml'] if '-beta.' in sys.argv[2] else ['latest-mac.yml','beta-mac.yml']
for name in names:
    (archive.parent/name).write_text(text)
PY

# A fresh install opens the disk image first, so it is signed, notarized and stapled too.
dmg="$output/Stoke-$version-macOS-arm64.dmg"
rm -f "$dmg"
# The designed window: the Ember background, the app beside Applications, the app icon on the
# volume. dmgbuild writes Finder's layout without driving Finder, so this works on a locked Mac;
# it is the build electron-builder downloads, checksum pinned, for its own DMG target.
designed_dmg() {
  local art="$root/apps/desktop/resources/dmg"
  local png="$art/putmancode-dmg-background.png" png2x="$art/putmancode-dmg-background@2x.png"
  [[ -f "$png" && -f "$png2x" ]] || { echo "no background images in $art" >&2; return 1; }
  node - "$root/apps/desktop/package.json" "$work/dmgbuild-path" <<'NODE' || return 1
const {createRequire} = require('node:module');
const {writeFileSync} = require('node:fs');
const {resolve} = require('node:path');
const [, , from, out] = process.argv;
const builder = createRequire(createRequire(from).resolve('electron-builder/package.json'));
const {downloadBuilderToolset} = builder('app-builder-lib/out/util/electronGet.js');
// The same bundle as dmg-builder 26.16.1's getDmgVendorPath.
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
downloadBuilderToolset({
  releaseName: 'dmg-builder@1.2.5',
  filenameWithExt: `dmgbuild-bundle-${arch}-75c8a6c.tar.gz`,
  checksums: {
    'dmgbuild-bundle-arm64-75c8a6c.tar.gz': '793404d0c96687e27d5ee40a668d498c92e36a64d6c2906df511031adb33cbeb',
    'dmgbuild-bundle-x86_64-75c8a6c.tar.gz': '1664972f9cc2d6e8fce3b63e42cd30078aff602669c5856939c4519921200433',
  },
})
  .then((dir) => writeFileSync(out, resolve(dir, 'dmgbuild')))
  .catch((error) => { console.error(error); process.exitCode = 1; });
NODE
  local dmgbuild
  dmgbuild=$(cat "$work/dmgbuild-path")
  [[ -x "$dmgbuild" ]] || { echo "dmgbuild is missing at $dmgbuild" >&2; return 1; }
  # One TIFF with both sizes, so Retina screens get the sharp one.
  tiffutil -cathidpicheck "$png" "$png2x" -out "$work/dmg-background.tiff" >/dev/null || return 1
  local icon
  icon="$app/Contents/Resources/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconFile' "$plist")"
  [[ "$icon" == *.icns ]] || icon="$icon.icns"
  python3 - "$work/dmg.json" "Stoke $version" "$app" "$icon" "$work/dmg-background.tiff" <<'PY' || return 1
import json, os, sys
out, title, app, icon, background = sys.argv[1:]
# Positions are icon centers in the artwork (apps/desktop/resources/dmg). The window's size
# counts Finder's title bar (32 pt on current macOS), so 464 shows the artwork's 432 pt. Its y
# counts up from the bottom of the screen.
settings = {
    "title": title,
    "background": background,
    "icon-size": 120,
    "text-size": 12,
    "format": "UDZO",
    "compression-level": 9,
    "filesystem": "HFS+",
    "window": {"position": {"x": 400, "y": 360}, "size": {"width": 640, "height": 464}},
    "contents": [
        {"x": 166, "y": 214, "type": "file", "path": app, "name": "Stoke.app", "hide_extension": True},
        {"x": 474, "y": 214, "type": "link", "path": "/Applications"},
    ],
}
if os.path.isfile(icon):
    settings["icon"] = icon
with open(out, "w") as f:
    json.dump(settings, f, indent=2)
PY
  "$dmgbuild" -s "$work/dmg.json" "Stoke $version" "$dmg"
}
if ! designed_dmg; then
  # A plain window beats no release.
  echo "sign-putmancode-beta-mac: WARNING: the designed disk image failed; making a plain one" >&2
  rm -f "$dmg"
  mkdir "$work/image"
  ditto "$app" "$work/image/Stoke.app"
  ln -s /Applications "$work/image/Applications"
  hdiutil create -quiet -volname "Stoke $version" -srcfolder "$work/image" -format UDZO "$dmg"
fi
codesign --force --timestamp --sign "$PUTMANCODE_MAC_SIGNING_ID" "$dmg"
notarize "$dmg"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
hdiutil verify -quiet "$dmg"
spctl --assess --type open --context context:primary-signature -vv "$dmg" 2>&1 | grep -F "source=Notarized Developer ID" >/dev/null || fail "Gatekeeper does not accept the disk image"
