# AUR packaging

> [!NOTE]
> Stoke is not on the AUR. This directory is the upstream project's packaging for its own
> `t3code-bin` and `t3code-nightly-bin` AUR packages, which install the upstream app, not Stoke.
> `.github/workflows/publish-aur.yml` runs its job only in the upstream repository, and Stoke's
> release workflows never call it. Stoke's Linux downloads are the server archives on
> [GitHub Releases](https://github.com/putman-technologies/putman-code/releases).

The packages repackage the upstream x86_64 and ARM64 AppImages from its GitHub Releases.

## Publishing

The upstream release workflow calls `.github/workflows/publish-aur.yml` after publishing a GitHub
release; the workflow can also be run manually for a specific tag. It selects the stable or nightly
package, then updates its version and both architectures' asset names and checksums, builds it
for the host architecture, regenerates `.SRCINFO`, and pushes it to the AUR.

To validate a release on Arch Linux:

```bash
sudo pacman -Syu --needed base-devel github-cli jq namcap
GH_TOKEN=$(gh auth token) RELEASE_TAG=v0.1.7 \
  packaging/aur/scripts/release.sh
```
