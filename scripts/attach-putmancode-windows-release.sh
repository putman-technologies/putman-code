#!/bin/bash
# Attach the verified Windows installer from a desktop release build to that version's draft
# GitHub release, so Windows ships the same code as Mac and Linux.
#
# A beta attaches the build's installer, its block map and beta.yml. A stable version attaches the
# build's installer, its block map and latest.yml, plus a copy of latest.yml as beta.yml: beta
# installations read beta.yml from whichever release the feed lists first, stable ones included.
# A stable installer must carry an Authenticode signature; a beta may be unsigned until Windows
# signing is set up.
#
# The release must be a draft at the build commit. No draft yet, a published release, or a draft
# at another commit is left alone with a warning, and the build still passes. Other Windows
# installers on the draft are removed, and an existing SHA256SUMS is rewritten from the assets'
# GitHub digests so it stays correct.
#
# Needs GH_REPO (owner/name) and a GitHub token that can write releases. --dry-run reads the
# release but only prints the changes.
set -euo pipefail
shopt -s inherit_errexit

fail() {
  echo "attach-putmancode-windows-release: $*" >&2
  exit 1
}
# Leaves the release alone without failing the build.
skip() {
  echo "::warning::Windows installer not attached: $*"
  exit 0
}

[[ $# -eq 3 || ($# -eq 4 && $4 == --dry-run) ]] || fail "usage: $0 VERSION COMMIT INSTALLER_DIR [--dry-run]"
version=$1 commit=$2 build_dir=$3 dry_run=${4:-}
: "${GH_REPO:?Set GH_REPO to the repository that holds the releases}"
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[1-9][0-9]*)?$ ]] || fail "'$version' is not a beta or stable version"
[[ $commit =~ ^[0-9a-f]{40}$ ]] || fail "'$commit' is not a full commit SHA"
tag="v$version"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Runs a command that changes the release, or prints it in a dry run.
change() {
  if [[ -n $dry_run ]]; then
    printf 'dry run:'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

feed_value() {
  sed -n "s/^$2: *//p" "$1" | head -n 1 | tr -d "'\""
}

# Prints the installer that the feed $3 in folder $1 names, after checking that the feed is for
# version $2 and that the installer and its block map beside it match the feed.
checked_installer() {
  local folder=$1 expected=$2 feed=$1/$3 exe
  [[ -s $feed ]] || fail "$feed is missing"
  [[ "$(feed_value "$feed" version)" == "$expected" ]] || fail "$feed is not for $expected"
  exe=$(feed_value "$feed" path)
  [[ $exe == "Stoke-$expected-x64.exe" ]] || fail "$feed names an unexpected installer '$exe'"
  [[ -s $folder/$exe && -s $folder/$exe.blockmap ]] || fail "$exe or its block map is missing from $folder"
  [[ "$(openssl dgst -sha512 -binary "$folder/$exe" | base64 -w 0)" == "$(feed_value "$feed" sha512)" ]] ||
    fail "$exe does not match the SHA-512 in $feed"
  echo "$exe"
}

# Prints "signed" when the Windows executable $1 carries an Authenticode signature (its PE
# certificate table is not empty) and "unsigned" otherwise. The build's Windows job has already
# checked that a signature is valid.
signature_state() {
  python3 -I - "$1" <<'PY'
import struct, sys
with open(sys.argv[1], "rb") as file:
    head = file.read(65536)
if head[:2] != b"MZ":
    sys.exit(f"{sys.argv[1]} is not a Windows executable")
pe = struct.unpack_from("<I", head, 0x3C)[0]
if head[pe:pe + 4] != b"PE\0\0":
    sys.exit(f"{sys.argv[1]} has no PE header")
optional = pe + 24
magic = struct.unpack_from("<H", head, optional)[0]
if magic not in (0x10B, 0x20B):
    sys.exit(f"{sys.argv[1]} has an unknown PE format")
# The certificate table is data directory 4; each directory is an offset and a size.
directories = optional + (96 if magic == 0x10B else 112)
size = struct.unpack_from("<I", head, directories + 4 * 8 + 4)[0]
print("signed" if size > 0 else "unsigned")
PY
}

# Collects one jq expression's results over every release page into a JSON array. gh prints string
# results without quotes, so each result goes through tojson first.
all_releases() {
  gh api "repos/$GH_REPO/releases?per_page=100" --paginate --jq "$1 | tojson" | jq -s .
}

# Find the draft first, so a missing or unrelated release only warns, whatever the version.
# GitHub lets drafts share a tag, so this never creates one: two drafts for a version would leave
# the release steps guessing which to fill.
matches=$(all_releases ".[] | select(.tag_name == \"$tag\") | {id, draft, prerelease, target_commitish, assets: [.assets[] | {name, digest}]}")
case $(jq length <<<"$matches") in
  0) skip "there is no $tag draft yet. Create it at $commit, then re-run this job." ;;
  1) release=$(jq '.[0]' <<<"$matches") ;;
  *) fail "more than one release uses the tag $tag" ;;
esac
[[ $(jq -r .draft <<<"$release") == true ]] || skip "$tag is already published, so it is left as it is."
target=$(jq -r .target_commitish <<<"$release")
[[ $target == "$commit" ]] || skip "the $tag draft is at $target, not this build's $commit."

if [[ $version == *-beta.* ]]; then
  installer=$(checked_installer "$build_dir" "$version" beta.yml)
  signature=$(signature_state "$build_dir/$installer")
  [[ $signature == signed ]] || echo "::warning::$installer is unsigned."
  uploads=("$build_dir/$installer" "$build_dir/$installer.blockmap" "$build_dir/beta.yml")
else
  installer=$(checked_installer "$build_dir" "$version" latest.yml)
  signature=$(signature_state "$build_dir/$installer")
  [[ $signature == signed ]] || fail "$installer is unsigned, and a stable Windows release must be signed"
  # Stable installations only follow GitHub's latest full release.
  [[ $(jq -r .prerelease <<<"$release") == false ]] ||
    echo "::warning::The $tag draft is marked as a prerelease, so stable installations won't see it. Publish it as a full release."
  # Beta installations follow the newest release, stable ones included, and read beta.yml.
  cp "$build_dir/latest.yml" "$work/beta.yml"
  uploads=("$build_dir/$installer" "$build_dir/$installer.blockmap" "$build_dir/latest.yml" "$work/beta.yml")
fi

has_asset() {
  jq -e --arg name "$1" 'any(.assets[]; .name == $name)' <<<"$release" >/dev/null
}

change gh release upload "$tag" --clobber "${uploads[@]}"
# Installers before Stoke 2.0 were named Putman-Code-<version>-x64.exe.
jq -r --arg keep "$installer" '.assets[].name | select(test("^(Stoke|Putman-Code)-.+-x64\\.exe(\\.blockmap)?$")) |
  select(. != $keep and . != $keep + ".blockmap")' <<<"$release" |
  while read -r stale; do
    echo "Removing the older Windows file $stale"
    change gh release delete-asset "$tag" "$stale" --yes
  done

if [[ -n $dry_run ]]; then
  if has_asset SHA256SUMS; then echo "dry run: would rewrite SHA256SUMS"; fi
  exit 0
fi
# The writes go by tag. Re-read the release by ID to confirm nobody published or moved it meanwhile.
current=$(gh api "repos/$GH_REPO/releases/$(jq -r .id <<<"$release")" --jq '{draft, target_commitish, assets: [.assets[] | {name, digest}]}')
[[ $(jq -r .draft <<<"$current") == true && $(jq -r .target_commitish <<<"$current") == "$commit" ]] ||
  fail "$tag was published or moved off $commit while the Windows files were attached. Check its assets by hand."
for upload in "${uploads[@]}"; do
  name=${upload##*/} expected="sha256:$(sha256sum "$upload" | cut -d ' ' -f 1)"
  [[ $(jq -r --arg name "$name" '.assets[] | select(.name == $name) | .digest' <<<"$current") == "$expected" ]] ||
    fail "GitHub's copy of $name does not match the verified file"
done
if has_asset SHA256SUMS; then
  jq -e 'all(.assets[]; .name == "SHA256SUMS" or (.digest // "" | startswith("sha256:")))' <<<"$current" >/dev/null ||
    fail "an asset on $tag has no SHA-256 digest, so SHA256SUMS can't be rewritten"
  jq -r '.assets[] | select(.name != "SHA256SUMS") | "\(.digest | ltrimstr("sha256:"))  \(.name)"' <<<"$current" |
    LC_ALL=C sort -k 2 >"$work/SHA256SUMS"
  gh release upload "$tag" --clobber "$work/SHA256SUMS"
  echo "Rewrote SHA256SUMS for the new Windows files"
elif has_asset "$installer"; then
  # An earlier run got this far. Replacing SHA256SUMS deletes the old copy first, so it may have
  # been lost when that run failed.
  echo "::warning::The $tag draft has no SHA256SUMS. If an earlier run of this job removed it, attach one covering every file before publishing."
fi
echo "Attached ${uploads[*]##*/} to the $tag draft"
