# Settings and project overrides

Stoke separates **device preferences** (saved locally per browser/device, like Appearance and Confirmations) from **server settings** (stored on each environment, like Threads, Worktrees, and Source control).

On desktop and web, **Projects**, **Providers**, **Threads** and **Source control & issues** are in the main settings list. Use **About** to see the installed version and check for desktop updates. Expand **Advanced** for scheduled tasks, worktrees, browser and device tools, the archive, and maintenance. Settings search opens the matching control directly, including controls inside an Advanced section.

## Scope and inheritance

Use the **"Applying settings for …"** selector at the top of Settings (web/desktop) or the header filter (mobile) to choose which **environment(s)** and **project** you are editing:

- **All environments**: Bulk-edits every currently connected environment (offline environments keep their values). Controls show **Mixed** where environments disagree.
- **Project scope**: Creates a project override for that setting without changing environment defaults. Settings that cannot be overridden appear read-only.
- **Inheritance order**: `Project override` → `Environment setting` → `t3.json` in the repo → `Built-in default`. Leave a setting on **Inherit** to defer to the next tier.
- Click the **layers icon** beside a server setting to inspect its inheritance chain, jump to overriding projects, or **Reset all** back to the environment default.
- **Per-project providers**: With a project selected in **Settings → Providers**, toggling a provider enables or disables it for that project only (in either direction). Running turns finish; no new turns start on a disabled provider.

## Pin and archive projects

- **Pin**: Pinned projects sort first in project pickers, the command palette, the sidebar filter, and mobile (`mod+shift+p` on a highlighted row, or **Settings → Projects**).
- **Archive**: Archive finished projects in **Settings → Projects** (mobile: **Settings → Projects → Organize**). Archived projects leave pickers while keeping their threads, settings, and files; unarchive anytime from Settings.
- **Reorder**: Drag a project in the sidebar's **Projects** list to reorder it, or right-click it and choose **Move up** or **Move down**. Pinned and unpinned projects reorder within their own group. The first move switches **Settings → General → Project order** to **Manual**; choose another order there to go back. Each device keeps its own order.
- **Folders**: Click the folder button next to **All projects** to make a folder in the sidebar's **Projects** list, then type its name. File a project by dragging it onto the folder, or right-click the project and choose **Move to folder**. Click a folder's name to show the threads of all its projects. Use the arrow to collapse it, and right-click it to rename, reorder or delete it. Deleting a folder keeps its projects. Each device keeps its own folders.
- Pinning or archiving a project that exists on multiple machines requires all of those machines to be connected.

## Share projects and provider instances

Once you add people in **Settings → Sharing & access → People** (see [Remote access](./remote-access.md#share-projects-with-people)):

- **Shared with**: In **Settings → Projects**, pick who sees a project. **Only you** keeps it to yourself. A person sees a shared project's threads, yours included, and starts their own there.
- **Belongs to**: On a Claude or Codex instance in **Settings → Providers**, pick the person whose threads use it. Their threads never use yours, so give each person at least one instance of their own. An instance that belongs to someone keeps its sign-ins in that person's folder on the server unless you set a home folder. Other providers would sign in as you, so they cannot belong to a person yet.

## Project icons and multi-repo projects

- **Icons**: In **Settings → Projects**, set an icon, emoji, monogram, or image (applies across checkouts). Without one, Stoke generates a two-character monogram (or single CJK character) from the project name.
- **Multiple repositories**: See [Projects with several repositories](./multi-repo-projects.md).

## Worktree settings

Configure worktrees in **Settings → Worktrees** (environment default or project override):

- **Projects inside another repository**: A project folder that sits inside a repository without being committed to it can't start a worktree; Stoke names that repository's root instead of checking out the whole parent tree. Add the repository root as the project, or run `git init` in the folder and create an initial commit.

- **Branch naming**: Choose a static prefix (default `t3/`), model-selected semantic prefix (`feat/`, `fix/`), or custom instructions. Falls back to the temporary branch name if generation fails or collides.
- **Submodules** (under Advanced): Defaults to recursive checkout; set to **Top level only** or **Skip** (or `"worktreeSubmodules"` in `t3.json`) for repos with heavy nested submodules.
- **Sparse checkout**: Set `"worktreeSparsePatternsPath"` in `t3.json` to a repo-relative file of Git sparse-checkout patterns (non-cone syntax; requires Git 2.35+; enables `extensions.worktreeConfig`). Set Submodules to **Skip** if you don't want submodules initialized under excluded paths.
- **Worktree location** (per machine): Set an absolute path (e.g. `D:\worktrees` or `~/worktrees`) to store new worktrees elsewhere. Existing worktrees stay where they are; cleanup covers both folders.
- **Fast worktree checkout (macOS beta)**: Enable **Settings → Labs → Fast worktree checkout** (Git 2.42+) to clone new worktrees via APFS copy-on-write from a local cache. Falls back to normal checkout for cross-drive paths, sparse checkouts, or Git LFS/filter repos.

### Storage cleanup

Enable automatic cleanup in **Settings → Worktrees → Cleanup** (off by default; runs on startup, on change, and hourly). Projects can set **Automatic worktree cleanup** to **Inherit**, **Off**, or **Custom**.

- **Triggers**: Inactive days, days after settlement (`0` = next cleanup), merged PRs (including GitHub squash/rebase merges into the default branch), or settled/archived threads with no commits beyond the default branch.
- **Safety**: Active sessions and shared worktrees are never removed. **Keep worktrees with local changes** defaults to **Uncommitted changes** (protects tracked edits and untracked files; removes ignored files like `.env`/build output). Choose **Any local files** (also protects ignored files except `node_modules`) or **Edited tracked files** (protects tracked edits only).
- **Delete with deleted threads**: Enable **Delete worktrees with deleted threads** to automatically clean up safe worktrees once their last thread is deleted.
- **Scratch folders**: Inactive and settled rules also apply to [no-project scratch folders](./thread-sidebar.md#start-without-a-project) (skipped if they contain a Git repo or enabled scheduled task). Because scratch files aren't in Git, deleted files cannot be recovered.
- **Manual run**: Click **Delete now** to run rules immediately and inspect what was removed, kept, or orphaned (untracked folders are listed but never auto-deleted).
- **Captures and logs**: Browser captures and rotated logs have separate machine-wide retention periods.

## Keep the default branch current

Enable **Settings → Source control & issues → Automatically pull** to fast-forward clean default-branch checkouts from their configured upstream. Skips checkouts with local changes, untracked files, local commits, other branches, or no upstream.

## Scheduled tasks and webhooks

Create and manage scheduled tasks in **Settings → Scheduled tasks** (web, desktop, and mobile).

- **Schedules**: Recurring fixed-time schedules use the target environment's time zone. **Once** uses your local time zone (runs on reconnect if offline).
- **Destination**: Choose **New thread each run**, **One thread (continue conversation)**, or **One thread (fresh session each run)**. Deleting a target thread deletes tasks bound to it; archiving a target thread causes runs to fail (settle it instead).
- **Controls**: Edit, pause, resume, run now (except webhook tasks), or delete from the list.

### Webhook automations

Choose **On webhook** as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). The URL uses the environment's address, so it works wherever that address is reachable, for example over Tailscale or your own proxy (see [Remote access](./remote-access.md)). Click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`).
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; non-matching requests are logged as **Filtered**.
- **Deduplication & coalescing**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Coalesce key** with a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Coalesced updates are rate-limited to 60/min (`HTTP 429`).
- **Offline delivery**: The environment must be running and reachable to receive a request. Stoke builds have no hosted relay that holds requests while it is offline.
- **Debugging**: Open **Deliveries** from a task's menu (web/desktop) to inspect recent payloads and rendered prompts.

## Project GitHub page

Right-click a project in the sidebar and choose **Open project GitHub**. **Needs your attention** explains failed checks, merge conflicts and review requests. **What changed** shows the PR description. **Review changes** opens the file comparison and existing GitHub review and merge controls. **What’s live?** shows the last successful production deployment and the PRs and direct commits on the default branch since then. The page reports when GitHub cannot verify that comparison.

For a workflow attached to a pull request, use **Configure workflow button** in the PR menu.

## Project Second Brain

In **Create project**, select **Save this project to Second Brain** to remember this project's chats and files on its Stoke environment. The option starts off. In **Project settings** you can include an existing project's history, or turn it off for that checkout. Turning it back on includes the project's available history again.

Open **Second Brain** in the workspace rail to browse a project's saved chats, files, notes and tags. Write notes in Markdown. Link notes with `[[Note title]]`, group them with `#tags`, and use **Link** to add a chat or saved file. Selecting a link to a note that does not exist offers to create it, and renaming a note updates the links to it. A note lists the notes that link to it, and a chat lists the notes that mention it. **Map** shows everything as a graph: drag to pan, scroll to zoom, filter by type, and select a node to open it. Search at the top looks through every project with Second Brain on.

Ask a chat in the project to “search Second Brain” for a phrase or file name. A result identifies the original conversation and any saved file copies. Uploaded files retain their original bytes. New documents and media captured in a turn's Git checkpoint are copied into Second Brain. Code changes, existing repository documents and pasted OneDrive links remain references. To keep a full copy of an existing file, attach the file itself to a project message. A link alone does not connect a OneDrive account.

Delete a note or a saved entry from its page. **Clear Second Brain** deletes a project's saved chats, copied files and notes without changing the chats themselves; turning Second Brain off offers the same choice. Removing a project deletes its Second Brain data.
