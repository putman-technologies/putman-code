<img src="assets/putman/putmancode-mark.svg" width="72" height="72" alt="">

# PutmanCode

PutmanCode is a desktop workspace for coding agents. Organize work into projects and chats, review pull requests, and run your configured GitHub workflows.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, PutmanCode can control it.

## On a Mac

Open **PutmanCode.app**. The default workspace has a light editor and a navy project sidebar. Choose **Dark** or **System** in **Settings → Appearance** to change the appearance.

Projects and thread history are stored under `~/.putman-code/userdata`. Your repository stays in the folder you chose when adding the project. Fresh installs keep Chromium preferences under `~/Library/Application Support/PutmanCode`. Upgrades from the earlier fork reuse its existing `Putman Code` profile. Set `PUTMANCODE_HOME` to choose another app data directory.

PutmanCode discards product analytics and keeps project token and cost reports in your environment. See [PutmanCode telemetry](./docs/user/telemetry.md) for diagnostics and notification settings.

The Projects list stays above the thread list. Select a project to filter its chats, or use its pencil button to start a chat there. Right-click a project and choose **Open project GitHub** to see its open pull requests and what is live in production.

### Sign in to an agent

PutmanCode needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. [Provider setup](./docs/user/install.md#providers) has the steps for each agent.

## Sharing Mac updates

For distributing signed releases to other Macs, follow the [PutmanCode Mac release guide](./docs/operations/putmancode-mac-releases.md).

## Running PutmanCode from source

With [Vite+](https://viteplus.dev/guide/) installed, use these commands to start the desktop app.

```sh
git clone https://github.com/putman-technologies/putman-code.git
cd putman-code
vp i
vp run dev:desktop
```

Use `vp run build:desktop:bundle` to compile the desktop client and bundled server. The [development runbook](./docs/operations/00_development.md#first-checkout) covers the rest of the setup, and the [architecture overview](./docs/internals/01_architecture.md) explains how it works.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Origins and license

PutmanCode is a fork of [T3 Code](https://github.com/pingdotgg/t3code) and is distributed under the [MIT license](./LICENSE). It is an unofficial project and is not affiliated with or endorsed by T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md) for the upstream trademark policy.
