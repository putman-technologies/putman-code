# FAQ

## Is Stoke a harness?

No. A harness turns an LLM into an agent (tools, execution loop, and results)—like Claude Code's Agent SDK or Codex App Server. Stoke drives those harnesses through one fast interface; it does not work without at least one installed agent.

Bring your own: Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, or any [ACP agent](./providers-acp.md). See [Provider setup](./install.md#providers).

## Why use Stoke instead of Claude Code or the Codex app?

- **Bring your own subscription**: Use Claude, Codex, and every other agent you already have installed in one place.
- **Remote-first**: Run agents on a server and drive them from your desktop, a browser, or your phone.
- **iPhone app**: Approve steps, review PRs, and steer threads from your phone.
- **Built on open source**: Stoke is based on [T3 Code](https://github.com/pingdotgg/t3code), which is MIT licensed.

## Can I use Stoke with my Claude Code subscription?

Yes.

## How much does Stoke cost?

Stoke is free. You pay your own model and agent providers. The optional [Stoke account](./putmanplus.md), which syncs your setup, is free too. Plans for working with teammates are on the [Stoke website](https://putmantech.com/stoke#pricing).

## Can I fork or redistribute Stoke?

Yes. Stoke is distributed under the [MIT license](../../LICENSE).

## Why is my Claude 5-hour limit draining so fast?

Claude in Stoke drains your 5-hour limit at the same rate as Claude Code directly (an earlier Anthropic Agent SDK discrepancy has been resolved). If you still see it, [update Stoke](./updating.md) on the machine running your agents.

## How do I use Stoke remotely?

Your agents run wherever the Stoke server runs (desktop, server, or VPS). Turn on network access on that machine and pair your other devices over your local network or Tailscale, or add the machine over SSH from the desktop app. See [Remote access](./remote-access.md).

## How do I use Stoke on my phone?

Install the [iPhone app](https://apps.apple.com/app/id6849709449) and pair it with your computer using a pairing link or QR code. If you use a [Stoke account](./putmanplus.md), you can sign in on the phone instead. The phone is a remote control—your host computer runs the agents and must stay on. See [Mobile app](./install.md#mobile-app) and [Remote access](./remote-access.md).

## Why does my connection keep dropping?

Open **Settings → Environments**, find the machine, and choose **Details**—the first failed check identifies the cause. See [Connection troubleshooting](./t3-connect-troubleshooting.md). A Tailscale route works well as a fallback when your local network is unreliable.

## Will I get banned for using my subscription?

No. Stoke stays within the TOS of Claude Code, Codex, Google Antigravity, Grok Build, and official ACP bindings.

## Can I add a bunch of accounts for one provider?

Stoke intentionally does not include an automatic multi-account switcher to avoid risking provider TOS bans. Adding a separate work/personal account is supported ([Codex](./providers-codex.md#use-multiple-accounts), [Claude](./providers-claude.md#multiple-accounts-and-presets)). For larger pools managed externally (e.g. via [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)), Stoke can display pooled limits under Usage ([Connect a hub](./usage.md#connect-a-cliproxyapi-hub)).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another provider instance in **Settings → Providers** with its own environment variables and endpoint (your subscription setup stays untouched). See [OpenRouter for Claude](./providers-claude.md#openrouter-and-local-routers) and [Providers](./install.md#providers).

## Does Stoke support local models?

No. Stoke focuses on frontier coding agents.

## Does my code go to Putman Technologies?

No. Code and prompts go directly from your machine to your chosen provider. Your devices connect straight to your own host; there is no hosted relay in between.

Stoke sends no product usage data. Desktop error reports stay off unless you turn them on. A [Stoke account](./putmanplus.md) is optional; it stores your synced settings, and it encrypts API keys and chat backups on your devices first. See [Stoke telemetry](./telemetry.md) and the [privacy policy](https://putmantech.com/stoke/privacy).

## Worktrees are eating my disk. How do I clean them up?

Enable automatic cleanup or run **Delete now** in **Settings → Worktrees → Cleanup**. See [Storage cleanup](./project-settings.md#storage-cleanup).

## Is there voice input?

Yes—on-device speech on iPhone and macOS 26+ desktop, or via a paired environment on web/desktop/mobile. See [Voice input](./voice-input.md).

## Does it work on Windows, Mac, and Linux?

The desktop app runs on Apple silicon Macs and Windows (x64). The server also runs on Linux (x64 and arm64), which you can drive from the desktop app, a browser, or your phone. There is no build for Intel Macs, and Windows users can also run agents inside WSL. See [Install](./install.md).

## Why is my provider not showing up?

Usually the provider CLI is not installed, not signed in, or not on the `PATH` of the **server machine** (especially with version managers). Authenticate on the server machine first (e.g. `codex login` or `claude auth login`) and set **Binary path** in **Settings → Providers** if needed.
