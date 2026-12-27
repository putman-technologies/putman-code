# Distributing PutmanCode for Mac

Friends on Apple silicon install the first signed, notarized PutmanCode build in Applications. The app checks your public GitHub Releases feed and offers **Download** and **Install** when a newer stable release is available. The personal previews through v0.0.3 use an ad-hoc signature and require a manual switch to the first Developer ID build. Older previews labeled 0.1.10 also need that manual switch because 0.0.1 sorts below 0.1.10.

## One-time setup

1. Enroll in the Apple Developer Program. Create a **Developer ID Application** certificate and install it with its private key in the release Mac's keychain. Confirm the identity with `security find-identity -v -p codesigning`.
2. Configure notarization for electron-builder. For an App Store Connect team API key, set `APPLE_API_KEY` to the path to its private key file, plus `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` in the release environment. Keep the key outside the repository.
3. Use the public repository `putman-technologies/putman-code` for the desktop update feed. Sign in to GitHub CLI on the release Mac with access to publish a release. The installed apps can read the feed anonymously.
4. Keep the bundle identifier `com.putmantechnologies.putmancode` and signing team consistent across releases. Native passkeys are optional and require their own provisioning profile and associated domain when enabled.

## Release from GitHub Actions

1. Merge the reviewed release code and workflow to the repository’s default branch. Set the desktop and server versions together with `node scripts/update-release-package-versions.ts VERSION`. Pick a higher stable version for each published update.
2. In GitHub **Settings → Environments**, create **mac-release** and restrict it to the default branch. Add five environment secrets. `CSC_LINK` contains the base64-encoded password-protected .p12 export of your Developer ID Application identity and private key. `CSC_KEY_PASSWORD` unlocks that export. `APPLE_API_KEY` contains the full .p8 text of the App Store Connect team key for notarization. `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` identify that key. The Infisical sync covers repository secrets only, so ask Austin to add one for this environment instead of entering the secrets in GitHub; see [Secrets and API keys](../../AGENTS.md#secrets-and-api-keys-infisical).
3. Open **Actions → Draft PutmanCode Mac release → Run workflow** on the default branch. The job builds the DMG and updater ZIP, checks the extracted ZIP’s Developer ID signature and Apple notarization ticket, and verifies the feed owner, version and SHA-512 hash.
4. Open the draft under **Releases** to review its assets. Publishing the stable release makes it available to signed installations on the feed. Friends who have a personal preview install the first signed DMG manually. Trial the next higher signed release through **Check for Updates** on one Mac before wider distribution.

## Publish a stable version

From the commit you intend to ship, set a higher version than the last public build. This example is for 0.0.4 on Apple silicon. Install dependencies with `vp i` first. Commit and push the version change and the features to release before setting the tag target.

```sh
node scripts/update-release-package-versions.ts 0.0.4
```

Build into a fresh, version-specific directory. The DMG target also emits the updater ZIP and metadata. Supply the same Apple signing identity on each build.

```sh
T3CODE_DESKTOP_UPDATE_REPOSITORY=putman-technologies/putman-code \
  vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 \
  --build-version 0.0.4 --signed --output-dir release/friends-0.0.4
```

Mount the DMG. Verify the app with `codesign --verify --deep --strict`, `spctl --assess --type execute --verbose`, and `xcrun stapler validate`, each followed by the path to the app. Check that its Resources/app-update.yml names your GitHub owner and repository. Check that latest-mac.yml lists 0.0.4 and the ZIP filename in the output directory.

Create a draft GitHub Release with the DMG for first installs, the ZIP for updates, the generated blockmaps, and latest-mac.yml. Preserve the generated asset filenames. Verify the draft and publish it as a stable release.

```sh
gh release create v0.0.4 --repo putman-technologies/putman-code \
  --target "$(git rev-parse HEAD)" --draft --title "PutmanCode 0.0.4" \
  --generate-notes release/friends-0.0.4/*.dmg release/friends-0.0.4/*.zip \
  release/friends-0.0.4/*.blockmap release/friends-0.0.4/latest-mac.yml
gh release edit v0.0.4 --repo putman-technologies/putman-code --draft=false --latest
```

On a second Mac with the previous signed build in Applications, check for an update from the app, download, install, and confirm the new version and existing projects. Run this trial before inviting more friends. Intel Macs need an x64 or universal build and a feed containing the matching artifacts.

[Electron macOS signing](https://www.electronjs.org/docs/latest/tutorial/code-signing) · [Electron Builder updates](https://www.electron.build/docs/features/auto-update/) · [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)

## Desktop beta updates

Mac and Windows beta installations check GitHub's beta feed. Each release needs the installable DMG and EXE, both beta manifests, the Mac update ZIP, and matching block maps. Electron's Mac updater checks the installed application's designated signing requirement before accepting its replacement. Use the same release identity for every beta. Beta 1 through 6 require a one-time installer download.

1. Push the versioned source to `release/1.0.0`. Right away, create a GitHub draft prerelease for the version at that exact commit, then wait for **Build PutmanCode desktop release**. Keep the exact commit and successful run ID. After the Windows installer installs and launches, the build's **Attach the Windows installer to the draft release** job adds the EXE, its block map and `beta.yml` to the draft. It removes older Windows installers from the draft and rewrites `SHA256SUMS` if the draft has one. A stable version gets its EXE, block map and `latest.yml`, plus a copy of `latest.yml` named `beta.yml` for installations still on a beta, and its installer must be signed (see [Windows signing](#windows-signing)). If the draft was missing or at another commit, the job only warns: fix the draft, then re-run that job.
2. On the release Mac, download the `mac-signing-candidate` artifact and run `scripts/sign-putmancode-beta-mac.sh INPUT.zip OUTPUT VERSION` with the release version. It signs with Developer ID, has Apple notarize and staple the app and a disk image, and writes the update ZIP, its block map and `beta-mac.yml`. Set:
   - `PUTMANCODE_MAC_SIGNING_ID`: the SHA-1 of the Developer ID Application identity in the login keychain, and `PUTMANCODE_APPLE_TEAM_ID`: its team.
   - `PUTMANCODE_NOTARY_KEY`: the path to the App Store Connect API key (`AuthKey_<key ID>.p8`, owner-only, outside any repository), and `PUTMANCODE_NOTARY_ISSUER`: its issuer ID. Set `PUTMANCODE_NOTARY_KEY_ID` if the file was renamed.
   - Or `PUTMANCODE_NOTARY_PROFILE`, a `notarytool store-credentials` profile. notarytool keeps it in the Local Items keychain, which macOS closes while the screen is locked, so signing then fails until the Mac is unlocked. The key file has no such limit.
3. Attach the candidate's ZIP, ZIP block map and `beta-mac.yml` to the draft, and check that it has the Windows EXE, EXE block map and `beta.yml` from step 1. Attach both native Linux SSH archives and a `SHA256SUMS` file covering every other file on the release before publishing the desktop update.
4. Push that same commit to a new branch named `verify/desktop-beta-<version>`. **Verify packaged PutmanCode beta updates** installs the preceding public beta on Mac and Windows and verifies its Update button, download, replacement, and relaunch. Attach the resulting `verified-beta-dmg` artifact to the draft, then regenerate `SHA256SUMS` so it covers the DMG too. Compare the GitHub release asset digests with the verified local files before publishing the prerelease.

A stable version follows the same steps, with these differences:

- Create the draft as a full release, not a prerelease. Stable installations only follow GitHub's latest full release, and the Windows job warns when a stable draft is a prerelease.
- Before publishing, check that the draft has `latest.yml` and `beta.yml` for Windows and `latest-mac.yml` and `beta-mac.yml` for Mac, each naming the new version. The update check in step 4 covers beta installations only.
- Publish with `gh release edit v<version> --draft=false --prerelease=false --latest`. Then check that `releases/latest/download/latest.yml` and `releases/latest/download/latest-mac.yml` on the repository name the new version.

The Developer ID key and the API key stay on the release Mac.

### Windows signing

The release build signs the Windows app, its native modules and the installer with Azure Artifact Signing (formerly Trusted Signing) through jsign, as an individual publisher. It signs when these repository secrets are set, through Infisical (see [Secrets and API keys](../../AGENTS.md#secrets-and-api-keys-infisical)):

- `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`: the Entra app (service principal) that signs. Give it the **Artifact Signing Certificate Profile Signer** role on the certificate profile.
- `AZURE_TRUSTED_SIGNING_ENDPOINT`: the account's region endpoint, such as `https://eus.codesigning.azure.net`.
- `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME` and `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`: the Artifact Signing account and its Public Trust certificate profile.
- `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`: the certificate's common name, the validated legal name exactly as the certificate shows it. Installed apps accept an update only from this publisher.

With every secret set, the Windows job checks that the installer and the installed app carry valid, timestamped signatures from that publisher, and that the app's update settings name it. With none set, a beta builds unsigned with a warning, and a stable version fails: Windows leaves beta only once it is signed. Some secrets set but not all is an error.

Once a signed build ships, keep every later Windows build signed by the same publisher: signed installations refuse unsigned updates and updates from another publisher. To change the publisher, for example to the company, first ship a release signed by the old publisher whose update settings accept both names.
