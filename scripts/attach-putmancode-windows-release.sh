#!/bin/bash
# Attach the verified Windows installer from a desktop release build to that version's draft
# GitHub release, so Windows ships the same code as Mac and Linux.
#
# A beta attaches the build's installer, its block map and beta.yml. Windows stays in beta, so a
# stable version attaches the newest published Windows beta instead of the build's latest.yml:
# beta installations read beta.yml from whichever release the feed lists first.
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

# Prints the installer that beta.yml in folder $1 names, after checking that the feed is for
# version $2 and that the installer and its block map beside it match the feed.
checked_installer() {
  local folder=$1 expected=$2 feed=$1/beta.yml exe
  [[ -s $feed ]] || fail "$feed is missing"
  [[ "$(feed_value "$feed" version)" == "$expected" ]] || fail "$feed is not for $expected"
  exe=$(feed_value "$feed" path)
  [[ $exe == "Putman-Code-$expected-x64.exe" ]] || fail "$feed names an unexpected installer '$exe'"
  [[ -s $folder/$exe && -s $folder/$exe.blockmap ]] || fail "$exe or its block map is missing from $folder"
  [[ "$(openssl dgst -sha512 -binary "$folder/$exe" | base64 -w 0)" == "$(feed_value "$feed" sha512)" ]] ||
    fail "$exe does not match the SHA-512 in $feed"
  echo "$exe"
}

# Collects one jq expression's results over every release page into a JSON array. gh prints string
# results without quotes, so each result goes through tojson first.
all_releases() {
  gh api "repos/$GH_REPO/releases?per_page=100" --paginate --jq "$1 | tojson" | jq -s .
}

# Find the draft first, so a missing or unrelated release only warns, whatever the version.
# GitHub lets drafts share a tag, so this never creates one: two drafts for a version would leave
# the release steps guessing which to fill.
matches=$(all_releases ".[] | select(.tag_name == \"$tag\") | {id, draft, target_commitish, assets: [.assets[] | {name, digest}]}")
case $(jq length <<<"$matches") in
  0) skip "there is no $tag draft yet. Create it at $commit, then re-run this job." ;;
  1) release=$(jq '.[0]' <<<"$matches") ;;
  *) fail "more than one release uses the tag $tag" ;;
esac
[[ $(jq -r .draft <<<"$release") == true ]] || skip "$tag is already published, so it is left as it is."
target=$(jq -r .target_commitish <<<"$release")
[[ $target == "$commit" ]] || skip "the $tag draft is at $target, not this build's $commit."

if [[ $version == *-beta.* ]]; then
  source_dir=$build_dir
  installer=$(checked_installer "$source_dir" "$version")
else
  newest_beta=$(all_releases '.[] | select((.draft | not) and .prerelease and any(.assets[]; .name == "beta.yml")) | .tag_name' |
    jq -r '.[] | select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+-beta\\.[1-9][0-9]*$"))' | sort -V | tail -n 1)
  [[ -n $newest_beta ]] || fail "no published Windows beta to carry into the $tag draft"
  source_dir=$work/carried
  gh release download "$newest_beta" --pattern beta.yml --dir "$source_dir"
  exe=$(feed_value "$source_dir/beta.yml" path)
  [[ $exe == "Putman-Code-${newest_beta#v}-x64.exe" ]] || fail "$newest_beta beta.yml names an unexpected installer '$exe'"
  gh release download "$newest_beta" --pattern "$exe" --pattern "$exe.blockmap" --dir "$source_dir"
  installer=$(checked_installer "$source_dir" "${newest_beta#v}")
  echo "Windows stays in beta: carrying $installer from $newest_beta into $tag"
fi

has_asset() {
  jq -e --arg name "$1" 'any(.assets[]; .name == $name)' <<<"$release" >/dev/null
}

change gh release upload "$tag" --clobber "$source_dir/$installer" "$source_dir/$installer.blockmap" "$source_dir/beta.yml"
jq -r --arg keep "$installer" '.assets[].name | select(test("^Putman-Code-.+-x64\\.exe(\\.blockmap)?$")) |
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
for file in "$installer" "$installer.blockmap" beta.yml; do
  expected="sha256:$(sha256sum "$source_dir/$file" | cut -d ' ' -f 1)"
  [[ $(jq -r --arg name "$file" '.assets[] | select(.name == $name) | .digest' <<<"$current") == "$expected" ]] ||
    fail "GitHub's copy of $file does not match the verified file"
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
echo "Attached $installer, its block map and beta.yml to the $tag draft"
