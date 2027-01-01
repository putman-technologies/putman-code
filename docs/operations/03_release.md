# Release Runbook

Stoke ships from the `release/1.0.0` branch. **Build Stoke desktop release** (`.github/workflows/putmancode-desktop-release-build.yml`) builds and tests the Windows installer, the macOS signing candidate and the Linux SSH archives. **Draft Stoke Mac release** (`.github/workflows/putmancode-mac-release.yml`) and **Verify packaged Stoke beta updates** (`.github/workflows/putmancode-beta-upgrade.yml`) cover the rest. Follow [Distributing Stoke for Mac](./putmancode-mac-releases.md) for versions, draft releases, Mac signing, the beta update check, and publishing. Stoke has two channels: stable and beta.

The rest of this page covers build rules that apply to every release, then the upstream release workflows that stay in the repository but do not run here.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the CLI archive from `downloads.putmantech.com/stoke` (`STOKE_DOWNLOADS_URL` in `packages/shared/src/cliRelease.ts`, served by [infra/downloads](../../infra/downloads/README.md)). Attach both Linux SSH archives (`t3-<version>-linux-<x64|arm64>.tar.gz`) and `SHA256SUMS` before publishing the desktop update.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). Stoke publishes CLI archives only for glibc Linux. Desktop-managed SSH never downloads upstream's archives: a Mac host runs its own Stoke app's server at the same version, and musl Linux hosts are not supported (`packages/ssh/src/tunnel.ts`). There is no macOS x64 CLI archive in any case (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.

## Windows payload topology and update validation

Windows packages the bundled server and its unpacked native modules in `resources/server.asar` (+ `server.asar.unpacked`) and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

Set repository secrets in Infisical, not in GitHub. See [Secrets and API keys](../../AGENTS.md#secrets-and-api-keys-infisical).

### Apple signing and notarization (macOS)

See [Distributing Stoke for Mac](./putmancode-mac-releases.md#one-time-setup). Stoke's bundle identifier is `com.putmantechnologies.putmancode`. Native passkeys are optional; they need a provisioning profile with Associated Domains (`MACOS_PROVISIONING_PROFILE`) and the Clerk setup in [Managed tunnel setup](./02_connect-setup.md#desktop-passkeys), which Stoke does not use. The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile.

### Azure Trusted Signing (Windows)

See [Windows signing](./putmancode-mac-releases.md#windows-signing).

## Upstream release workflows (not used for Stoke)

These workflows came from the upstream project. Each one, or the job that does its work, has a `github.repository` condition that names the upstream repository, so none of them publish anything here:

- `release.yml` and the `release-desktop.yml` it calls: the upstream stable, nightly and preview release train, its npm `t3` launcher, hosted web app and marketing site deploys, and the `update-feed` nightly pointer.
- `publish-aur.yml`: upstream's AUR packages (see [packaging/aur](../../packaging/aur/README.md)).
- `deploy-relay.yml`: the managed tunnel relay. No relay is deployed for Stoke (see [infra/relay](../../infra/relay/README.md)). `relay-preview.yml` has no such condition, but it deploys only for a pull request labeled `relay:preview`, and this repository has no such label or `relay-preview` environment.
- `mobile-eas-production.yml`, `mobile-android-apk.yml`, `mobile-dev-client.yml` and `mobile-nitro-cd.yml`: upstream's store, Google Play and TestFlight builds.

Do not add a Stoke secret or variable to make one of these run. Change the Putman workflows instead.

### Update feed

`release.yml` also maintains upstream's nightly update pointer, the `update-feed` release's `nightly.json`. Stoke publishes no nightlies. Its installations follow GitHub's latest full release (stable) or, with beta updates on, the beta manifests (`beta.yml`, `beta-mac.yml`) described in [Desktop beta updates](./putmancode-mac-releases.md#desktop-beta-updates).

### PR macOS previews

Applying the `preview:mac` label to a pull request triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit; label is removed automatically. These jobs are not limited to the upstream repository, but they need the signing secrets that `desktop-macos-preview-publish.yml` reads.

### Managed tunnel cleanup rollout

For a relay you deploy yourself: `RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.
