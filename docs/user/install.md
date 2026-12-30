# Install Stoke

Stoke runs coding agents on your computer (or server) and lets you control them from the desktop app, a browser, or the iPhone app. Install Stoke on the machine where your agents will run first.

## Download

Download Stoke from [putmantech.com/stoke](https://putmantech.com/stoke) or from [GitHub Releases](https://github.com/putman-technologies/putman-code/releases).

| Platform                   | File                                                                 |
| -------------------------- | -------------------------------------------------------------------- |
| Mac (Apple silicon)        | `Stoke-<version>-macOS-arm64.dmg`                                    |
| Windows (x64)              | `Stoke-<version>-x64.exe`                                            |
| Linux server (x64 / arm64) | `t3-<version>-linux-x64.tar.gz` or `t3-<version>-linux-arm64.tar.gz` |

There is no Linux desktop app and no build for Intel Macs. Stoke is not published to package managers such as Homebrew, winget, Scoop, the AUR, or Nix.

## First launch on Mac or Windows

Open Stoke and choose the computer where your agent will run. For a VPS, choose **Add environment** and connect by SSH or pairing link. If you already use Stoke+, sign in on the same screen to restore your settings, themes and saved server addresses.

Choose **Continue** to see the agents on the selected computer. Sign in to an agent, review the projects and chat history you want to import, then choose **Start**. If there’s no history to import, choose **Add project** in the workspace to open a folder or clone a repository.

Choose **Skip setup** to go straight to the workspace. You can reopen the guide from **Settings → General → Open setup guide**.

## Requirements

You need at least one installed, authenticated coding agent (provider) before starting a thread. You can launch Stoke first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Command line

### With the desktop app

The desktop app installs Stoke's command-line tool as `putmancode` on first launch. Manage it under **Settings → About → Advanced → putmancode command**. Use **Add to PATH** if needed, then open a new terminal.

`putmancode` takes the same commands as `t3` in this guide. For example, `putmancode up` works like `t3 up`.

- **Open a folder in the running desktop app**: Run `putmancode app` (or `putmancode app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### On a Linux server

The easiest way is to add the server from the desktop app: open **Settings → Environments → Add environment → SSH**. Stoke installs and updates its server there for you ([Desktop-managed SSH](./remote-access.md#desktop-managed-ssh)).

To install the `t3` command by hand, download the release archive into Stoke's data folder and let it install itself:

```bash
version="<release version without the leading v>"
arch=x64 # or arm64
dir="$HOME/.putman-code/runtime/versions/$version"
mkdir -p "$dir"
curl -fsSL "https://github.com/putman-technologies/putman-code/releases/download/v$version/t3-$version-linux-$arch.tar.gz" \
  | tar -xz -C "$dir" --strip-components=1
"$dir/t3" install
```

`t3 install` puts the `t3` command in `~/.local/bin` (set `T3CODE_INSTALL_BIN_DIR` to choose another folder). The archive needs no Node.js. Stoke builds its server only for glibc-based Linux, so this archive does not run on Alpine or other musl-based systems.

| Task                          | Command                                                                 |
| ----------------------------- | ----------------------------------------------------------------------- |
| Start server and open web app | `t3` (or `t3 ./my-project`)                                             |
| Start server without browser  | `t3 serve`                                                              |
| Set up remote access          | `t3 up` ([Remote access](./remote-access.md))                           |
| Run in the background         | `t3 service install` ([Background service](./background-service.md))    |
| Update                        | `t3 update`                                                             |
| Reclaim database space        | `t3 doctor` ([Details](./background-service.md#reclaim-database-space)) |
| Uninstall                     | `t3 uninstall`                                                          |

If `t3` reports a server is already running, connect with `t3 pair` or pass a separate `--base-dir`. Run `t3 --help` for all commands.

### Intel Macs

There is no Stoke desktop app or `t3` build for Intel Macs. You can build a server from source with `vp` ([development runbook](../operations/00_development.md#first-checkout)):

```bash
git clone https://github.com/putman-technologies/putman-code.git
cd putman-code && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

### Windows Subsystem for Linux

Turn on **Settings → Sharing & access → WSL backend** and choose a distro to run agents and projects inside WSL (install provider CLIs inside that distro). Stoke manages its own server runtime inside WSL automatically.

## Mobile app

Install the iPhone app from the [App Store](https://apps.apple.com/app/id6849709449). The mobile app connects to a server on another machine via [remote access](./remote-access.md). There is no Google Play listing.

- If the mobile app crashes on launch, open **Settings → Diagnostics** on the next launch to copy recent startup crash reports.

## Providers

Open **Settings → Providers** (web or desktop), select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**.

| Provider         | Install and authenticate                                                                                                                | Guide                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**        | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**       | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**   | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**  | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**     | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**         | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**           | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**    | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**           | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **ACP Registry** | Add GitHub Copilot and other agents in **Settings → Providers → Add provider → Show more**.                                             | [ACP](./providers-acp.md)                 |

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during Stoke's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 t3 serve
```

| Provider     | Environment variable                   |
| ------------ | -------------------------------------- |
| Codex        | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build   | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity  | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro         | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide index](./README.md): overview of how Stoke works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Updating Stoke](./updating.md): keep apps, servers, and providers up to date.
