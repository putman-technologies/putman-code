#!/usr/bin/env bash
set -euo pipefail
repo=putman-technologies/putman-code
api="repos/$repo"
source_sha=9bb71ff4972719d1e1e1efffef4c4bbbe2293fd4
primary_sha=74528dcfd3c6bc49ad44a20bfbbb907e309d1edf
alternate_sha=12d518b38e395d31bcd2be2da1a23d2c2aa38587
tag=v1.0.0-beta.15
release_id=464952374
zip=Putman-Code-1.0.0-beta.15-arm64.zip
dmg=PutmanCode-1.0.0-beta.15-macOS-arm64.dmg
scratch=$(mktemp -d)
cd "$scratch"

pins() {
  cat <<'PINS'
8c088a762ea0f0487d69cf51daa1b7f3692d0bb0ed8c17300dc9efef41484832  beta-mac.yml
b0dcb50e6ba7cb021fa0804ebd055f49532cf38e35814f44fbd52b8a6e5a0729  beta.yml
1dcca7ae0e030b0f4f33854d77a62202bd78b568882028b2b4fd1d81dcb3f04c  Putman-Code-1.0.0-beta.12-x64.exe
37ea0a62422463aced0727e3199fdaa823fc2135fe1986fa6f6e5c12eaae8c96  Putman-Code-1.0.0-beta.12-x64.exe.blockmap
e9457906ba962062b5d1c3d2fad20db6d10ced04fc7d12bc5d5b01f72fb3b6da  Putman-Code-1.0.0-beta.15-arm64.zip
43091f69c708c6df4192abceb141c93893f03fc472223044f85df44abfd0a737  Putman-Code-1.0.0-beta.15-arm64.zip.blockmap
8d0cfcf595974ca1149209c3be7eacdd84ed5475a0194d9d4115b5446b84a1f4  t3-1.0.0-beta.15-linux-arm64.tar.gz
519abe60e3a087c00fbba5179e3e5da19b58e9d4a27e03bd8b7a8d3c26a16abe  t3-1.0.0-beta.15-linux-x64.tar.gz
PINS
}
read_draft() {
  gh api "$api/releases/$release_id" > release.json
  jq -e --arg tag "$tag" --arg src "$source_sha" '.tag_name==$tag and .prerelease and .target_commitish==$src' release.json >/dev/null
}
check_digests() {
  while read -r hash name; do
    jq -e --arg n "$name" --arg d "sha256:$hash" '[.assets[]|select(.name==$n and .digest==$d and .state=="uploaded")]|length==1' release.json >/dev/null
  done < "$1"
}
check_order() {
  local published_tag
  published_tag=$(gh api --paginate "$api/releases?per_page=100" --jq '.[]|select(.draft==false and (.tag_name|test("^v1\\.0\\.0-beta\\.[0-9]+$")))|.tag_name' | sort -V | tail -1)
  case "$published_tag" in v1.0.0-beta.13|v1.0.0-beta.14|v1.0.0-beta.15) ;; *) echo "Review public beta $published_tag before publishing"; return 1 ;; esac
  gh api "$api/releases/tags/$published_tag" > previous.json
  while read -r hash name; do
    jq -e --arg n "$name" --arg d "sha256:$hash" 'any(.assets[];.name==$n and .digest==$d)' previous.json >/dev/null
  done < <(pins | awk '$2=="beta.yml" || $2~/x64.exe/')
  gh api "$api/git/matching-refs/tags/$tag" | jq -e --arg ref "refs/tags/$tag" --arg sha "$source_sha" 'all(.[]; .ref!=$ref or (.object.type=="commit" and .object.sha==$sha))' >/dev/null
  # Beta 14 has a separate job that can publish on success.
  gh api "$api/actions/runs/46664262871" | jq -e '.status=="completed"' >/dev/null
}
[[ "$(gh api "$api/git/ref/heads/verify/beta15-mac-9bb71ff497" --jq .object.sha)" == "$primary_sha" ]]
gh api "$api/actions/runs/46674981695" | jq -e --arg s "$source_sha" '.head_sha==$s' >/dev/null
gh api "$api/actions/runs/46674981695/jobs?per_page=100" | jq -e '
  [.jobs[]|select(.name|test("^Build and exercise the Linux SSH companion \\(arm64\\)$|^Build and exercise the Linux SSH companion \\(x64\\)$|^Install and exercise the Linux user service$"))] |
  length==3 and all(.[]; .conclusion=="success")' >/dev/null

verified_run=
for run in 46677912841 46681511491; do
  if [[ "$run" == 46677912841 ]]; then sha=$primary_sha; else sha=$alternate_sha; fi
  gh api "$api/actions/runs/$run" > run.json
  jq -e --arg sha "$sha" '.head_sha==$sha and .event=="push" and .path==".github/workflows/putmancode-beta-upgrade.yml"' run.json >/dev/null
  gh api "$api/actions/runs/$run/jobs?per_page=100" > jobs.json
  if jq -e '.conclusion=="success"' run.json >/dev/null; then
    jq -e '[.jobs[]|select(.name|startswith("upgrade ("))] | length==1 and .[0].conclusion=="success" and
      ([.[0].steps[]|select(.name=="Upgrade the installed Mac app and confirm relaunch" or .name=="Launch signed Beta 15 and exercise the in-app Tasks board")] | length==2 and all(.[];.conclusion=="success"))' jobs.json >/dev/null
    if [[ -z "$verified_run" ]]; then verified_run=$run; fi
  elif jq -e 'any(.jobs[]; (.name|startswith("upgrade (")) and (.runner_name//"")!="" and (.conclusion=="failure" or .conclusion=="timed_out"))' jobs.json >/dev/null; then
    echo "Inspect the acquired Mac runner failure in $run"; exit 1
  fi
done
[[ -n "$verified_run" ]] || { echo "Signed install, native relaunch and sidebar checks are still pending"; exit 1; }
echo "Using signed Mac verification run $verified_run"
gh api "$api/actions/runs/$verified_run/artifacts" > artifacts.json
jq -e '[.artifacts[]|select(.name=="verified-beta-dmg" and (.expired|not))]|length==1' artifacts.json >/dev/null
read -r id archive_hash < <(jq -r '.artifacts[]|select(.name=="verified-beta-dmg" and (.expired|not))|[.id,(.digest|capture("^sha256:(?<h>[0-9a-f]{64})$").h)]|@tsv' artifacts.json)
gh api "$api/actions/artifacts/$id/zip" > image.zip
echo "$archive_hash  image.zip" | sha256sum -c -
[[ "$(unzip -Z1 image.zip)" == "$dmg" ]]
unzip -q image.zip
# The test input contains the SHA-256 receipt GitHub used for the three signed assets.
gh run download "$verified_run" -R "$repo" -n mac-upgrade-inputs -D tested
(cd tested && sha256sum -c tested.sha256)
pins | awk '$2=="beta-mac.yml" || $2~/arm64.zip/' | sort > expected-mac
sort tested/tested.sha256 | diff - expected-mac
zip_sha512=$(openssl dgst -sha512 -binary "tested/$zip" | openssl base64 -A)
jq -e --arg z "$zip" --arg d "$zip_sha512" --argjson size "$(stat -c %s "tested/$zip")" '
  .version=="1.0.0-beta.15" and .path==$z and .sha512==$d and
  (.files|length==1) and .files[0].url==$z and .files[0].size==$size and .files[0].sha512==$d' tested/beta-mac.yml >/dev/null
{ pins; sha256sum "$dmg"; } | LC_ALL=C sort -k2 > SHA256SUMS
sha256sum SHA256SUMS > manifest.sha256
read_draft
pins > initial.sha256
check_digests initial.sha256
check_order
for name in "$dmg" SHA256SUMS; do
  if ! jq -e --arg n "$name" 'any(.assets[]; .name==$n)' release.json >/dev/null; then
    jq -e .draft release.json >/dev/null
    gh release upload "$tag" "$name" -R "$repo"
  fi
done
read_draft
check_digests SHA256SUMS
check_digests manifest.sha256
jq -e '(.assets|length)==10' release.json >/dev/null
check_order
if jq -e .draft release.json >/dev/null; then
  gh release edit "$tag" --repo "$repo" --draft=false --prerelease --latest=false
fi
read_draft
jq -e '.draft==false and .published_at' release.json >/dev/null
check_digests SHA256SUMS
check_digests manifest.sha256
[[ "$(gh api "$api/git/ref/tags/$tag" --jq .object.sha)" == "$source_sha" ]]
base="https://github.com/$repo/releases"
fetch_public() { curl -fLsS --retry 5 --retry-all-errors --max-time 120 "$1"; }
fetch_public "$base/download/$tag/beta-mac.yml" | cmp - tested/beta-mac.yml
fetch_public "$base/download/$tag/SHA256SUMS" | cmp - SHA256SUMS
for name in "$zip" "$dmg" beta.yml; do
  expected=$(awk -v n="$name" '$2==n{print $1}' SHA256SUMS)
  actual=$(fetch_public "$base/download/$tag/$name" | sha256sum | cut -d' ' -f1)
  [[ "$actual" == "$expected" ]]
done
for attempt in {1..10}; do
  if curl -fsSL --max-time 30 -H 'Cache-Control: no-cache' "$base.atom" -o public.atom &&
    python3 -c 'import sys, xml.etree.ElementTree as E; assert E.parse("public.atom").findtext("{*}entry/{*}id").endswith("/"+sys.argv[1])' "$tag"; then
    echo "Verified public feed and installer: $base/tag/$tag" >> "$GITHUB_STEP_SUMMARY"; exit 0
  fi
  sleep 10
done
echo 'Release published, public feed order still needs verification'; exit 1
