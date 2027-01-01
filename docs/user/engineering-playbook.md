# Engineering Playbook

The Engineering Playbook is a library of reviewed engineering prompts, kept in a private repository your team maintains on GitHub, Forgejo or Gitea. Stoke reads it on the server, shows it to the people you allow, and helps you run its workflows in a project one at a time or as a coordinated audit. That repository stays the source of truth: Stoke never changes the library except by opening a pull request for review.

Open it from **Engineering Playbook** in the sidebar, the book button in the composer, or the command palette. On a phone it is under **More → Engineering Playbook**.

## Set it up

An administrator connects the library once per environment in **Settings → Engineering Playbook**:

1. Enter the repository as `owner/name`, its host (`github.com`, your `name.ghe.com` GitHub Enterprise Cloud host, or your Forgejo or Gitea server such as `git.example.com`) and the branch or tag to follow.
2. Choose who can use it (see [Who can see it](#who-can-see-it)).
3. Select **Save**. The server syncs straight away, and **Sync now** runs a sync again at any time.

Stoke reads the repository with the sign-in the environment already uses for source control on that host (**Settings → Source control**). For Forgejo or Gitea, sign in on the server with `fj` or `gt` first; Stoke contacts no other server. It needs read access to the repository, and write access only if you want to propose changes from Stoke. No new token or secret is added, and nothing from the library is stored in Stoke's source code or app builds.

The repository needs a `catalog.json` at its root listing each workflow's ID, title, category, version, status, mode, description and prompt file. Prompt files must sit at `prompts/<category>/<name>.md`. A coordinated audit is a catalog entry with `"kind": "multi-workflow"` and a `suite` describing its phases.

## Who can see it

| Setting                                               | Who can use the library                                                                       |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Administrators only** (default)                     | Devices that can manage both settings and access, such as the environment owner's own devices |
| **Administrators and the devices chosen below**       | Administrators, plus the paired devices and links you pick                                    |
| **Every device that can read threads on this server** | No list: any device allowed to read threads                                                   |

Devices outside the list see the same "not available" message whether or not a library is set up. A device also needs permission to start threads before it can use a prompt or run an audit. Workflows still in review can only be run by administrators, unless you turn on **Let non-administrators run workflows in review**. Whoever runs one confirms each time that it is still in review. Rejected workflows are shown to administrators only.

Favorites, recently used workflows and run history belong to the device that made them. Administrators share one record across their own devices and can also see everyone's runs and usage.

## Browse the library

Search matches a workflow's ID, title, description and category. Filter by category, or switch between **All**, **Favorites** and **Recent**. Each workflow shows its version and status: **Approved**, **In review**, **Draft**, **Rejected** or **Retired**. Retired workflows are hidden unless you choose to show them, and name their replacement when they have one.

Select a workflow to preview its prompt. Prompt text is always shown as plain text and never run.

## Use a workflow

Nothing runs until you send it.

1. Choose the project and check its repository.
2. Read the full prompt.
3. Fill in the bracketed parameters, such as `[repo/ref]` or `[scope]`. Anything you leave blank stays in the text for you to edit.
4. Choose where the prompt goes: a new thread in the project, or the composer of the thread you are in when it belongs to the same project. Select **Put in composer**. The prompt arrives with a line naming the workflow, its version and the library commit it came from. If that composer already holds a draft, you choose whether to replace it or add the prompt after it.
5. Choose the provider, model and [permission mode](./permission-modes.md) as usual.
6. Send it when you are ready.

The run then appears in **History** with the workflow's ID and version, the project, the date and its status. History records no prompt text, parameters or replies.

The prompt asks the agent to end its report with a `playbook-findings` block. Stoke reads that block from the reply, so you can review each finding (severity, confidence, evidence, impact, recommendation and an acceptance test) and turn the ones you choose into issues. See [Findings and issues](#findings-and-issues).

## Coordinated audits

An audit runs several related workflows against one project as a single assessment, such as a complete health check, a security assessment or a production readiness review. Run a suite from the library, or pick two or more workflows and select **Run as assessment**.

Before it starts you review and approve:

- the project, provider, model and permission mode every run uses, which defaults to **Supervised**;
- how many runs may go at once, which defaults to one (several runs at once is only offered when every workflow is read-only, because runs share the project folder);
- an optional time limit, after which no new runs start;
- the parameters, which fill every workflow's prompt;
- any workflows still in review, which you must acknowledge.

Each workflow runs in its own thread, so you can follow it, answer its approval prompts or stop it like any other chat. Phases run in order. When a run fails in a phase that later phases depend on, the assessment pauses until you choose **Continue** or **Cancel**. Cancelling stops the runs under way and drops the ones that had not started.

The parameters are kept only until the assessment ends. The assessment page shows each run's status by phase and combines every run's findings, most severe first, with counts by severity. **Write consolidated report** puts a prompt with those findings into a composer, so an agent can write the final report. That prompt is sent only when you send it.

Starting and managing audits, and turning findings into issues, is available on desktop and web. On a phone you can follow an assessment, continue or cancel it, and read its findings.

## Findings and issues

Findings come from the agent's reply, so treat them as advisory: they need human review, and they are not a compliance certification. For each finding you can select **Create GitHub issue**, review and edit the title and body, and select **Create issue**. The issue is created in the project's own repository with the environment's source control sign-in. Nothing is filed without that confirmation.

The prompt tells agents never to include secrets, credentials, tokens or patient data in evidence. Check the evidence before you file an issue, especially in public repositories.

## Sync and offline use

**Sync now** reads the branch's latest commit. The library you see always comes from one commit, shown with the time of the last successful sync. The server keeps its copy, so the library still works while the Git host is unreachable.

A sync is refused as a whole, and the previous copy kept, when the catalog is invalid: a malformed file, a duplicate ID, a prompt path outside `prompts/<category>/<name>.md`, a missing prompt file, a suite that names a missing workflow, nests another suite or depends on a later phase, or files over the size limits. Administrators see each sync's result in **Recent syncs** under **Settings → Engineering Playbook**.

If the server loses access to the repository, or you point it at another repository, it deletes its copy of the old prompts.

A prompt you opened before a newer sync can no longer be inserted or run. Open it again to get the current version.

## Administration

In **Settings → Engineering Playbook**, administrators can also:

- see usage for each workflow: total runs, runs in the last 30 days, how many people used it, and how many completed or failed;
- review sync errors and catalog warnings, such as a prompt file whose version disagrees with the catalog;
- propose changes from a workflow's **Propose change** menu or the library: edit a workflow's title, description, category or prompt; approve, reject or retire it; bump its version; add a workflow; or rename a category.

A proposal opens a pull request in the library repository with the catalog and prompt file changes, and it names no one. The library changes only after a maintainer merges it and Stoke syncs. Proposing needs write access to source control here, and a sign-in for the library's host that can push branches to the repository.

## Privacy and security

- The library's repository and prompts are read only on the server. Clients receive only what the session is allowed to see.
- Prompt text never decides permissions. A run uses the provider, model and permission mode you chose, within any [managed policy](./managed-policy.md) limits, and existing approval prompts still apply.
- Running a prompt puts it in a thread. Like any thread, everyone who can read threads in this environment can read it.
- Run history stores the workflow ID, version, library commit, project, thread, date and status, but no prompt text, parameters or replies.
- [Telemetry](./telemetry.md) counts playbook requests under one name, and never includes prompts, findings, repository names or parameters.
