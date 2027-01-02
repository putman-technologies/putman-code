# Remote access

Drive Stoke from your phone, a browser, or another desktop app while your agents run on a host computer or server. The host must stay awake and running while you work.

Stoke connects to a host directly: over your local network, over Tailscale, or over SSH from the desktop app. Stoke builds include no hosted relay or tunnel service, so a device must be able to reach the host on one of these routes.

## Pair over a LAN or private network

- **Desktop host**: Turn on **Settings → Sharing & access → Network access** (restarts the desktop app) and create a one-time pairing link under **Authorized clients → Create link**. Closing the desktop app's last window stops its local server, so use the [background service](./background-service.md) for unattended access.
- **CLI / headless host**: Run `t3 up --lan` (background service) or `t3 serve --lan` (foreground), then run `t3 pair` to generate a QR code and pairing URL (`t3code://pair` opens directly in the desktop app). Check the settings with `t3 status [--json]`.
- **Browser**: Open the pairing URL in a browser on the other device. The host serves the Stoke web app itself. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Name your environments

Environments use their machine's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Environments**, run `t3 environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away. **Rename on this device…** changes the name on this device only.

### Phones signed in to your Stoke account

If you use a [Stoke account](./putmanplus.md), a phone or tablet signed in to the same account can connect to your servers without a pairing code. Choose how in **Settings → General → Stoke account → New phones**:

- **Ask on this computer** (default): each new phone waits until you allow it on this computer. Each phone asks once per computer.
- **Allow automatically**: phones connect without asking while Stoke is open on this computer. Anyone who knows your Stoke account password could too, unless two-step sign-in is on.

The computer's own server must accept connections from other devices, so turn on **Network access** or **Tailscale HTTPS** in **Settings → Sharing & access** first.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH). Stoke automatically learns LAN and Tailscale routes when network access is enabled, connects over the fastest working route, and switches back to higher-priority routes when you return home. On Android, connections follow the saved order. Reorder or add routes in **Settings → Environments** (**Add route**).

### Pair a phone with a managed VPS

On the desktop, open **Settings → Sharing & access**, choose the VPS under **Showing access for**, and select **Authorized clients → Create link**. On the phone, connect to the same tailnet, open **Add environment**, scan the new QR code, and tap the checkmark. Each phone gets its own pairing link and the permissions selected by its issuer.

The VPS administrator provisions the HTTPS address once for the running Stoke environment. The desktop and VPS runtime need the remote QR and address discovery updates respectively. The server checks that the HTTPS address answers with its own environment ID before offering it. If the VPS has no mobile address, contact the host administrator. For a long-lived deployment, run the service on a fixed loopback port so the private HTTPS route continues to reach it after restarts.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled.
- **CLI**: Run `t3 serve --tailscale-serve` or `t3 pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Machines that are often offline

Stoke learns which machines stay online. A machine that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another machine is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other machine can take the thread, also while it is online. There is no setting.

## Desktop-managed SSH

In the desktop app, open **Settings → Environments → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). Stoke starts a server on the host at the same version as your desktop app, or reuses a server already running there, and manages port forwarding automatically.

- **Linux (x64 or arm64) with glibc**, such as Debian, Ubuntu or Fedora: Stoke downloads its server to `~/.putman-code/runtime` on the host.
- **Apple silicon Mac:** Stoke has no server download for macOS. Install the Stoke app on that Mac, at the same version, and open it once. Stoke then runs the server from that app.
- **Other hosts**, including musl-based Linux such as Alpine: Stoke has no server download for them. They connect only if a `t3` command on the host's `PATH` reports exactly your desktop app's version. Stoke never falls back to the upstream open-source server.
- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `t3 auth session revoke <id>`.
- If you open the Stoke app on the host itself while a server started over SSH uses the host's default data folder (`~/.putman-code`), the app stops that server and uses the folder, and the SSH environment reconnects to the app's server. This interrupts work running on that server. A server from a newer Stoke version is left running, and the app explains how to stop it.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: Stoke lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo t3 browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the Stoke server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two Stoke machines so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Environments → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `t3 environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking. Update both machines first: older versions refuse links unless **Settings → Labs → Linked environments** is on (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.

### Send work to another machine when this one is busy

Turn on **Take new worktree tasks while … is busy** under a linked machine in **Settings → Environments → Linked environments**. One linked machine at a time can take this role. While CPU or memory on this machine is under pressure and the linked machine's is not, subagents that agents start with `isolation: "worktree"` run there instead. Everything else stays here:

- tasks that work in the parent's own folder
- tasks that name a machine, project or provider instance
- tasks whose parent commit is not on the remote's default branch yet (the other machine starts from its own fetch of that branch)
- tasks while the link is missing or expired, or the other machine does not answer

A task runs on the parent's provider and model there. If the other machine has no project for the repository, it clones it into `~/.putman-code/projects` and adds the project first. Ignored files such as `.env` are not copied, so use **Add to another machine** for projects that need them. Adding a project there needs a Full access link and a parent thread in Full access. If something fails before the task starts there, it runs here instead.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. If its turn is still running, **Stop and move** stops it first, and the thread picks up there where it left off. The **Move** button beside an agent in the overload warning opens the same choice.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

The thread continues there in a new worktree of the project with the same repository, and the copy here becomes read-only with a way to open it there. If the thread's branch is already checked out on the other machine, that checkout is left alone and the new worktree starts without a branch, on the thread's commit. Scheduled tasks that send to the thread stay on this machine and turn off the next time they run, so create them again on the other machine. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. A thread whose folder is not a Git repository with at least one commit cannot move.

Update Stoke on both machines before moving a thread with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other machine needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their threads stay on the original machine. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate checkout has only pushed commits that the thread’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `t3code/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the thread on later moves. The report lists work left behind, for example when a checkout contains unpushed LFS files or the bundle would exceed 50 MB.

If the other machine has one of these subagent branches checked out at a different commit, the move is refused. Switch that worktree to another branch before you try again.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

### Control your Mac from another machine

Agents can see and use your Mac's screen: take screenshots, click, scroll, type, and press keys. An agent on a VPS or another computer can do this on a linked Mac, for example "open my Mac's calendar and add lunch with Sam on Friday".

- **Full access only**: Nothing asks you before each click, so the agent's thread must run in Full access, and a linked machine needs a link with **Full access** to your Mac. Link it again with Full access to allow it.
- **macOS permissions**: The first time, macOS asks you to allow Stoke under **System Settings → Privacy & Security → Screen & System Audio Recording** and **Accessibility**. Quit and reopen Stoke after allowing screen recording.
- **Unlocked screen**: The Mac has to be awake and unlocked. A sleeping display is woken, but a locked screen stops the agent until you unlock it.
- Only the Mac's main display is used. Key combos assume a US keyboard layout; typed text works in any language.

## Share projects with people

Add a teammate to an environment so they can work in the projects you choose, on their own sign-ins.
This takes [Stoke Plus](./putmanplus.md#stoke-plus), and each environment holds up to three people.

1. Open **Settings → Sharing & access → People** and click **Add person**.
2. Tick the projects to share under their name, or use **Shared with** in a project's settings.
3. Click **Invite link** and send it to them. They pair with it like any pairing link, and their devices show under their name.

- **What they see**: Only the projects you share, and in them only their own threads. Yours stay private from them, and theirs from you, until someone is tagged.
- **Tag someone**: Type `@` and a person's name in a thread and send the message. It goes to that person, not to the agent: they get an alert, and the whole thread, past and future, appears in their sidebar. They can read it and reply with notes, but cannot message your agent. Tagged messages carry text only. An agent in a teammate's thread can also tag you when it needs help.
- **Stop sharing a thread**: Click **Shared with** at the top of the thread and remove the person (on mobile, tap **Manage** or **View notes** above the message box). Marking notes solved does not remove anyone.
- **What they can do**: Start threads, work in them and answer their agents' approvals. A thread they were tagged in is read-only for them; they can fork it to carry on in a thread of their own. They cannot change settings, manage access or providers, or use scheduled tasks, workflows, linked environments, computer use or passwords.
- **Their sign-ins**: Their threads run only on Claude or Codex instances that belong to them. Add one and set **Belongs to** (see [Settings and project overrides](./project-settings.md#share-projects-and-provider-instances)), then they sign in from a terminal in one of their threads (`claude`, then `/login`, or `codex login`). For cloud keys, save a dotenv file at the **Env file** path People settings shows under their name (copy it with the button next to it), and `chmod 600` it. Their agents and terminals get those values and none of yours, and `gh`, `aws`, `gcloud`, `az`, `kubectl` and `docker` keep their sign-ins in that person's folder.
- **Pull requests and issues**: They can read the repositories and trackers of the projects you share. To merge, comment, review or open a pull request, put their own `GH_TOKEN` in their env file; without one those actions are refused, and they never use your GitHub sign-in.
- **Browser**: Tabs in their threads use their own browser profiles, never yours.
- **Phone alerts**: Everyone gets alerts for the threads they started, and when someone tags them or replies with a note, on their own phones.
- **Remove**: **Remove…** signs out their devices and stops their invite links. Their threads stay and become visible to you.
- **Trust**: Private threads are hidden in Stoke, not locked away: whoever runs the machine can read its data. Their agents and terminals run as the same user on that machine as yours, so they can open the same files. Share an environment only with people you would trust with it.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** or via `t3 auth --help`.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `t3 pair`, `t3 auth pairing create`, or `t3 auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`). Re-pair with a fresh link to change an existing client's scopes.
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Environments → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same data folder, **Open in** still works locally).

## Troubleshooting

See [Connection troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
