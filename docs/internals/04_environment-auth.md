# Environment authentication

The environment issues its own sessions and enforces their capabilities. Cloud identity and relay
credentials belong to a separate trust boundary, described in [Managed tunnel](./06_t3-connect.md). A relay
token is never an environment login. See [SECURITY.md](../../SECURITY.md) for the overall threat
model.

## Scoped sessions and delegation

- **Narrowing only.** Pairing delegates a set of scopes. Exchanging a bootstrap credential can
  narrow a grant, never widen it. Client labels and device metadata have no authorization role.
- **`access:write` hands out what the session holds and revokes anything.** Every route that
  returns a credential to the caller requires `access:write` and every scope that credential
  carries: a pairing link, an MCP sign-in approval, a link code from a linked environment, and a
  guest link (which reads a thread). Revoking is not capped by the caller's scopes. Admitting a
  managed tunnel device is not delegation; see [Managed tunnel](./06_t3-connect.md).
- **Why the default grant includes management scopes.** `terminal:operate` and
  `orchestration:operate` already grant OS-user execution (which can invoke `t3 auth session issue`),
  so withholding access or relay management from the default grant would not be a real boundary.
  Narrower clients receive explicit scopes.
- **No recoverable secrets in read models.** Only the creation response returns a raw pairing
  credential; access listings expose metadata only.
- **DPoP binding.** Browser cookies, bearer tokens, and DPoP tokens share the scoped session model.
  DPoP binds tokens to a client proof key; an invalid proof must fail rather than fall back to
  bearer auth. Plain paired DPoP sessions renew in place so live sockets and Sharing & access rows
  stay stable; managed tunnel, CLI, and desktop sessions never self-renew so revoking/unlinking cuts
  them off.
- **WebSocket tickets and per-RPC authorization.** Bearer and DPoP clients mint short-lived tickets
  over authenticated HTTP so long-lived tokens never appear in socket URLs. DPoP RPC tickets stay
  proof-key bound at upgrade. A successful handshake grants no extra authority: every RPC declares
  and checks its required scope in [`RpcAuthorization.ts`](../../apps/server/src/auth/RpcAuthorization.ts).
- **Secret references need `providers:manage`.** A request that names a secret for the server to
  read needs `providers:manage` on top of its method's scope, whether the reference is saved in
  settings or used once, as in a secret request answered with a reference. Typed values need only
  the method's scope. Clients hide the secret provider picker from sessions without it.
- **Project scripts need `orchestration:operate`.** The host runs a saved project script itself,
  on worktree creation and on settle, so saving one needs `orchestration:operate` on top of
  `settings:write`, whether it arrives in a settings patch or a project update. A scheduled
  task's gate script is the same kind of host command and rides on the task's
  `orchestration:operate` save; agents cannot set one because MCP `schedule_task` omits it.
- **The Engineering Playbook has its own access list on top of RPC scopes.** Its prompts come
  from a private repository, and this source is public, so the server reads the repository with
  its existing GitHub credential and only the playbook service decides who sees the result. An
  administrator holds both `settings:write` and `access:write`; other sessions need a place on the
  library's list. The configuration lives in the playbook's own table, not in server settings,
  because settings are readable with `orchestration:read` and would reveal that a library exists.
  A session outside the list gets the same `unavailable` answer whether or not one is configured.
  Catalog fields never choose a run's scopes or permission mode: an assessment runs with the mode
  its person approved, capped by managed policy.
- **Backward-compatible scope evolution.** Token exchange intersects requested scopes with the
  pairing grant, dropping retired/unknown names and failing before consuming a link if none remain.
  Stored grants are never expanded when scopes split. Auth responses preserve legacy `scopes`
  alongside exact `permissions` so older clients and servers stay compatible.

## Non-standard principals

- **Guest links are not sessions.** [GuestShareService](../../apps/server/src/guest/GuestShareService.ts)
  issues HMAC tokens bound to one share in the thread projection—never `SessionStore` rows—so no
  RPC, WebSocket, or MCP route can accept one. Closing, replacing, or archiving the share revokes
  every token. Guest routes also require the managed tunnel to still serve the link's hostname (never
  rely on the request `Host` header alone). Stoke builds have no managed tunnel, so they cannot
  create guest links.
- **MCP clients (`mcp-client`) are a separate audience.** Outside agents authenticate on `/mcp` via
  PKCE OAuth ([McpOAuth](../../apps/server/src/auth/McpOAuth.ts)), with stateless client
  registration so unauthenticated callers cannot grow server state. Users grant read-only access or
  a runtime-mode ceiling rather than raw scopes. Every non-`/mcp` HTTP and WebSocket route rejects
  `mcp-client` sessions (except the read-only thread relay and client-pairing routes restricted to
  [peer links](./05_remote.md#peer-links)). Every MCP tool must statically declare its access level in
  [`McpToolAccess.ts`](../../apps/server/src/mcp/McpToolAccess.ts), and thread-only tools must still
  refuse outside callers in handlers—hiding from tool listings is only discovery. A workflow run
  picks its own modes, so only a caller at the broadest mode a thread may run in here (full access,
  or an administrator's ceiling below it) can start or change runs, change what workflows store, or
  read webhook paths. Narrower callers can still read runs.
- **A project's worktree layout commands run only as a person approved them.** The commands come
  from the project folder's `t3.json` and run as the server's OS user, so each runs only after a
  client session holding `terminal:operate` approved its exact text for that project.
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) is the only place they run and
  checks the approval, managed policy, and who asked at every run. Recording an approval is a
  client RPC only: `t3code/no-layout-command-approval-writes` keeps the write side out of every
  other module, MCP tools included. For an agent's own worktree request, a thread below Full access
  gets neither these commands nor the project's setup script, approved or not. The asking thread's
  modes are read when each is about to run, a thread recorded above the administrator's
  `maxRuntimeMode` is not in Full access, and neither is an asking thread that can no longer be
  read. A command that waited for another one's turn is checked again, who asked, file and
  approval, before it starts; one refused then ran nothing, so the project's `remove` does not run
  for it either.
- **A repository's push hooks run for an agent below Full access only as a person approved
  them.** `pull_request_create` pushes as the server's OS user, and Git would run the checkout's
  `pre-push` and `reference-transaction` hooks, which the agent may have written. By the rule
  above for who is in Full access, a thread below it gets every Git command of that call with
  hooks off (`GitVcsDriver.RepositoryHooks`), except the push itself once a person approved the
  hooks by a digest of their contents. Hooks are the files in the hooks directory and the ones
  Git's configuration defines (`hook.<name>.command` with `hook.<name>.event`, which Git 2.54 and
  later run, read from every configuration file Git reads and whatever those include). Off means
  `-c core.hooksPath=/dev/null` on the command line, which every supported Git honors, and
  `hook.<name>.enabled=false` for each configured hook. The driver reads the hooks again as its
  last step before starting that push. If they are not the approved ones, nothing is pushed and
  the person is asked about the hooks as they are now; if none is left to run, the push goes ahead
  with hooks off and no request. A hook file or a setting that cannot be read (anything but a
  missing file) fails the push: unknown never counts as no hook.
  The approved push gets a hooks directory of its own for as long as it runs, made under
  `push-hooks` in the server's state directory (outside every checkout, and not the system temp
  directory), holding one launcher per approved hook that starts the hook by its own path (so
  husky's `$0`-relative lookups still work); a file that appears among the repository's hooks
  during the push is not run, and every configured hook but the approved ones is disabled. Git
  skips a hook file it may not execute and pushes without it, so before Git starts the driver
  writes one more script there the same way and runs it. Unless that script ran and exited 0
  (the directory is on a `noexec` mount, the run was refused, or it did not end in time), nothing
  is pushed and the tool says the hooks could not be started. That is checked for the launchers
  only: a hook the launcher cannot start in turn fails the push in Git, as any failing hook does.
  Windows has no such permission and is not checked. The digest covers what it names and no more: each configured
  hook's name, command and the points of the push that start it, each hook file Git starts and, where that file is the shim husky 9
  and Vite+ install (`. "$(dirname "$0")/h"`), the runner `h` beside it and the script of the
  hook's name one directory up, such as `.husky/pre-push`. A named file edited after that last
  read and before Git starts it runs as edited, as does a configured hook added in that time.
  Only hooks are limited: other programs Git's configuration can name for a push, such as
  `core.sshCommand`, a credential helper or a remote helper, run as configured.
  The tool asks by MCP elicitation
  ([`McpClientInput`](../../apps/server/src/mcp/McpClientInput.ts)): a sessionless client is
  answered with the request and calls the tool again with the reply, so a handler that asks must
  be safe to run from the start twice. It reads that reply before any push
  (`McpClientInput.answered`): a decline pushes nothing, whatever the hooks are by then. A call
  asks at most three times; the request's state carries the count, so it holds across a
  sessionless client's calls. A client that cannot be asked gets the push with hooks off.
  The Claude and Codex adapters never answer a request Stoke's own tool made, whatever the
  turn's runtime mode and whatever was allowed for the session: it always reaches the person.
  In those threads the approval is the person's answer in the app, not the client's reply. The
  request is kept with the thread's MCP session under an id of its own and the state it was
  asked for; the adapter, which receives the person's pending-request response, leaves the
  answer with the thread's requests that ask that message; and the tool pushes only when the
  request the reply names (by the id in its state) holds an approval for that state. That reads
  the request once and ends it. A reply of "accept" for a request the person did not approve,
  or one that is gone because the server restarted or the thread's session was replaced, pushes
  nothing: the tool fails saying Stoke has no approval from the person, and the next call
  asks again. A decline or cancel in the reply pushes nothing whatever the app recorded.
  For a client Stoke shows no request for (an outside MCP client that declared elicitation,
  or a provider whose adapter does not pass on the person's answer), the client's reply is all
  there is and is taken as the person's answer.
  What those files go on to run, such as a package script or a file they source, is not part of
  the digest, so an approval is for the named files and not for everything the push executes.
- **Peer-link client pairing.** Only a full-access peer link may mint a one-time client pairing on
  the linked environment (since full-access agents can already run `t3 auth pairing create`). The
  linked side enforces this itself, and the operation stays a human-triggered RPC/HTTP route rather
  than an MCP tool. The same route mints a code that links another environment at a chosen access
  level, and the linking side's RPC requires the caller to hold that level's scopes.

### Desktop frontend selection

The [native picker](../../apps/desktop/src/window/DesktopFrontendPicker.ts) authorizes code and future edits to run with the desktop bridge and the existing app origin. Keep this decision outside renderer IPC, synced settings, deep links and agent tools. The desktop preference pins a canonical build folder or a development server origin and worktree public key. A URL alone cannot establish which checkout now owns a port.

The [Vite plugin](../../apps/web/vite/desktopFrontend.ts) keeps its signing key outside the served tree. The [desktop proxy](../../apps/desktop/src/electron/FrontendServer.ts) verifies fresh proofs for the connection and assets before serving them on the desktop origin. Vite hot reload notifications use the normal WebSocket, so use a trusted network. After a disconnect, the desktop keeps the override and reconnects only to the same pinned key. Once it installs the new instance, new requests reject the old one; per-request challenges already stop replayed proofs. The renderer can check whether an override is active and restore the bundled frontend. Only the native picker can select a new source.

### Reusable dev credential

Web development servers can accept a fixed `T3CODE_DEV_AUTH_TOKEN` across worktrees and ports on one
hostname (see the [development runbook](../operations/00_development.md#reusable-dev-credential)). It
grants administrative access and is ignored by desktop and non-development servers.

Each environment hashes the value into its own database record and keeps independent SQLite state,
signing keys, and revocation state. Normal credentials always take precedence: a rejected normal
credential never falls back to the reusable dev credential.

## People and member sessions

An environment has one owner and may have members. The owner has no row: a missing person id
means the owner everywhere, so an environment without people works as it did before. A member
is a row in `people`, and sees a project when `project_shares` names them for it. See
[`People.ts`](../../apps/server/src/people/People.ts).

- **A member signs in with an invite.** An invite is a pairing link with a `personId`. The server
  ignores the scopes asked for and grants `AuthMemberClientScopes`: reading and operating
  threads, previews, terminals, source control writes, and file reads and writes. It leaves out
  settings, provider management, maintenance, diagnostics, access, relay and the personal
  assistant, and refuses an invite for an MCP client or a peer link. The person is stored on the
  session row (`person_id`), not in the signed token, so a renewed session keeps it, and removing
  a person ends their sessions and invite links at once. CLI and MCP client sessions are always
  the owner's. If an upstream migration drops a `person_id` column, the server refuses to start
  rather than treat members as the owner.
- **`RPC_PERSON_ACCESS` is checked on top of scopes.** Every RPC has a rule in
  [`RpcAuthorization.ts`](../../apps/server/src/auth/RpcAuthorization.ts), and a new RPC does not
  compile without one. `any` answers nothing about a project, `owner` refuses members, `filtered`
  handlers narrow their own answer in `ws.ts` (the member fixture in `ws.test.ts` covers each),
  and a function names the projects and threads `People.allows` checks: threads to read, threads
  to act in, and threads about to be created. `dispatchCommand` takes these from the command. The
  owner skips the check. HTTP routes use `requireThreadVisible` and `requireProjectVisible`.
  Rules can also name repositories and issue scopes, which must be the named project's own
  checkouts and bound trackers, and folders, which must be the project's checkout, a folder in it
  or one of its git worktrees ([`projectFolder.ts`](../../apps/server/src/people/projectFolder.ts)).
  A draft's terminals belong to whoever opened them first
  ([`DraftTerminals.ts`](../../apps/server/src/terminal/DraftTerminals.ts)). That is kept in
  memory, so after a restart a member who opens a draft first gets it without the scrollback saved
  under it, which could be someone else's. Terminal, output, setup, search and browser streams
  end once their thread leaves the member's view. Unsharing a project stops the member's running
  turns and closes their terminals in its threads, and their draft terminals, which name no
  project; removing a person does that in all of their threads
  ([`MemberRevocation.ts`](../../apps/server/src/people/MemberRevocation.ts)).
- **A thread is private to whoever started it, the owner's and members' alike.** A tag
  (`thread_person_tags`) adds one person to the thread and its subagents, not to its forks, until
  the starter removes them. Once anyone was ever added, the owner's own reads are filtered too: a
  read that lists or names threads must go through `People`'s thread view for the owner as well as
  for members. Delegated work another machine runs for a member is followed as that member, since
  the owner cannot see it. A removed person's threads fall to the owner. This hides threads in the
  app; it is no boundary against the owner, or against agents that share the server's login.
- **A tagged person reads the whole thread but acts only in their own.** In a thread someone else
  started, their message would run on that person's sign-ins and tools, so they leave notes.
  Forking is how a member continues such a thread: the fork moves to an instance the forker may
  use, same driver first, and the conversation goes with it as context. Opening another person's
  thread leaves its read state alone.
- **The server stamps who did what.** `ThreadManagementService.withCreationProvenance` drops any
  person a client names and stamps the session's: `createdByPersonId` on new and forked threads,
  `senderPersonId` on messages and on answers to approvals and questions.
- **A member's agents run on their own sign-ins.** A provider instance with a `personId` (Belongs
  to, in its settings) serves only that person's threads; the owner's threads use only instances
  without one. Only Claude and Codex can belong to a person, since only they sign in under
  `<stateDir>/people/<personId>/claude` and `codex` (unless the owner chose another home):
  settings refuse binding another driver, and the registry leaves one bound by hand unavailable.
  Adding a person also adds their own Claude and Codex instances (`claude-<id>`, `codex-<id>`),
  and a member may run `provider.auth.*` for an instance bound to them without
  `providers:manage`, so they sign in as themselves on Welcome. A member may also add their own
  Claude or Codex, or remove one bound to them, with `people.ownAgent`: one of each, since a
  second would share the first's folder (and the owner's rules in it), and the new instance
  carries only its driver and the member, never a home, binary or environment. Installing,
  turning on and every other driver stay with the owner.
- **Tagging and asking for help are one record.** `help.post` appends to `help_entries`: a
  `request` naming the people it tags (none named is a member asking the owner, or a member's
  agent doing so through the `ask_owner_for_help` tool, offered only in members' threads), then
  `note`s from anyone in the thread, until one posts `solved`. Solving closes the conversation and
  keeps the tags. The notes are for people; no agent reads them, and a message that tags someone
  never reaches the thread's agent. Each entry alerts the others' phones at once, even while they
  are at a computer. `help.subscribe` sends only the entries on threads its caller can read. The owner sets the name members see (`ownerName`, Sharing &
  access); unset, they see "the owner". See
  [`HelpRequests.ts`](../../apps/server/src/help/HelpRequests.ts).
- **Merge and Deploy on a chat.** The chat header's Merge button merges the thread's pull
  request (committing, pushing and opening one first if there isn't one) through the usual
  pull request actions, then `ship.recordMerge` saves a `merged` event. Deploy runs
  `ship.deploy`, which dispatches only the project's `deployWorkflow` setting on the default
  branch and saves a `deploy` event. The server then follows the run with its own credential
  until it finishes (every 15 s, for up to 3 h). Both need `source-control:write`, and only
  the thread's creator or the owner may use them. A member's dispatch runs under their own
  `GH_TOKEN`, which needs Actions read and write. `ship.deploy` without a `threadId` only
  lists workflows, and only for the owner (the project settings' picker). `ship.subscribe`
  sends members only events in their projects. See
  [`ShipEvents.ts`](../../apps/server/src/ship/ShipEvents.ts).
  The server reads `<stateDir>/people/<personId>/env` (dotenv, kept at 0600; People settings shows
  the path) into that member's agents and terminals. It unsets the owner's inherited credentials:
  `AWS_*`, `AZURE_*`, `ARM_*`, `CLOUDFLARE_*`, `CLOUDSDK_*`, `GOOGLE_*`, `INFISICAL_*`, `OP_*`,
  `SSH_AUTH_SOCK`, forge, model and registry tokens, and any name ending in `_API_KEY`, `_TOKEN`,
  `_SECRET`, `_ACCESS_KEY`, `_PASSWORD`, `_PRIVATE_KEY` or `_DSN`. It points `GH_CONFIG_DIR`, the AWS credentials and
  config files, `CLOUDSDK_CONFIG`, `AZURE_CONFIG_DIR`, `KUBECONFIG` and `DOCKER_CONFIG` into the
  member's folder. A missing file reads as empty and still unsets them. See
  [`PersonEnvironment.ts`](../../apps/server/src/people/PersonEnvironment.ts).
- **Every member process carries `STOKE_PERSON_ID`.** Unsetting variables is not enough: a
  terminal starts an interactive shell that reads `~/.bashrc`, and Codex runs commands with
  `bash -lc`, which reads `~/.profile`. If those files load the owner's keys (for example by
  sourcing `~/.config/cloudflare/env`), a member's shell gets them back. So the server sets
  `STOKE_PERSON_ID=<personId>` in every member process: their provider sessions, their terminals,
  and setup scripts in threads they started. It sets it last, so neither the member's env file,
  the instance's variables nor a client's terminal variables can change or unset it, and it never
  passes an inherited `STOKE_PERSON_ID` to the owner's terminals. **A host's shell start-up files
  must respect it:** anything in `~/.bashrc`, `~/.profile`, `~/.zshrc` and similar that loads the
  owner's credentials must be skipped when it is set, for example
  `[ -z "$STOKE_PERSON_ID" ] && . ~/.config/cloudflare/env`. The server cannot enforce this; a
  start-up file that ignores the marker hands the owner's keys to members.
- **Forge writes use the member's own token.** A member's pull request and issue calls must name
  a repository or tracker of the project they name. Reads in it may use the owner's forge
  sign-in; writes (merge, comment, review, labels, create) use `GH_TOKEN` or `GITHUB_TOKEN` from
  the member's env file and are refused without one, and on forges other than GitHub
  ([`ActingMember.ts`](../../apps/server/src/people/ActingMember.ts)). MCP tools run as the member
  who calls them, so the same rules hold for their agents. A member's token wins over any
  credential pinned around the call, and the account a member's client routes and verifies pull
  request calls by is the one their own token signs in as, never the owner's. A member links,
  watches and relinks only pull requests of their thread's project's repositories, and the
  server's pull request sync reads a member's links only when they name one of those. Pull
  request media the server fetches for a member on the owner's sign-in must name, in its own URL,
  the shared repository the member names. Uploads name none, so the member's client loads those
  itself.
- **A member's commit and push buttons use their own Git credentials.** The call must name a
  project or thread the member works in and a folder of that project; pull, branch, worktree and
  init calls, which name only a folder, need it in a project shared with the member. The commit
  and push, the pull, and the fetches of preparing a pull request thread, creating a worktree or
  switching a branch, run under [`PersonGit`](../../apps/server/src/vcs/PersonGit.ts): the
  owner's inherited credentials unset, every credential helper from the owner's Git config
  dropped, no askpass and no SSH (the owner's keys sit in the shared home; GitHub SSH remotes are
  rewritten to HTTPS), and an inline helper for `https://github.com` that answers with the
  member's `GH_TOKEN` or `GITHUB_TOKEN`, read from `STOKE_GIT_TOKEN` in its environment, never
  from a command line. `GIT_AUTHOR_NAME` and `GIT_AUTHOR_EMAIL` from the env file sign their
  commits. Without a token they may commit, but a push is refused before Git starts. Any other
  push, fetch, pull or clone a member's call reaches, their agents' MCP tools included, gets the
  same policy from the acting member when no caller set one. Status polls and their background
  fetches are shared by every viewer, so they run as the server whoever's call started them.
- **The owner's personal tools stay the owner's.** A member's thread gets no computer use,
  passwords, notes vault, scheduled tasks, workflows (runs included), linked environments or
  environment MCP servers ([`McpToolAccess.ts`](../../apps/server/src/mcp/McpToolAccess.ts)), and
  its tools list shows only the project's MCP servers and the member's own skills. Members get no
  devices, device hub, cloud speech or voice cleanup, review guides, or forge lookups outside a
  project. A member's streams carry only their own provider instances and usage limits, and no
  tracker accounts. Phone alerts go to the phones of whoever started the thread, and a member
  cannot take over a phone registered to someone else.
- **Browser tabs use their thread's person's profiles.** A thread's server browser tabs open
  profiles in the namespace of the person who started it (`person:<personId>:<profileId>` under
  `server-browser/profiles`), with that person's catalog and default. Clearing a profile acts on
  the caller's own. A member watches a browser stream in threads they can read, and drives it,
  downloads and uploads included, only in their own.
- **This is not a sandbox.** Members are trusted teammates. People decide what each person sees,
  whose sign-ins their agents use, and who did what. A member's agents and terminals still run as
  the server's OS user, the same one the owner's run as, so they can read any file that user can,
  as the next section describes. That includes the owner's SSH keys and any sign-in kept in a file
  rather than in the variables unset above. Title and commit message generation still use the
  owner's model sign-in.

## The environment is the filesystem boundary

Projects are organizational boundaries, not filesystem sandboxes. `filesystem:read` permits reading
any file the server's OS user can read (for example, artifacts an agent writes in a temp directory,
or a folder a worktree links in from outside it). Writes stay inside the workspace root, symlinks
included; see [`WorkspaceFileSystem.ts`](../../apps/server/src/workspace/WorkspaceFileSystem.ts).

Signed asset URLs are bearer credentials for a single canonical file, rechecked by device/inode
identity on serve ([`AssetAccess.ts`](../../apps/server/src/assets/AssetAccess.ts)). They never
grant access to sibling files, with one exception: the URL of an HTML page opened from a workspace
also serves the files that page loads (styles, scripts, images, media, fonts and other pages) from
the page's own folder and the folders below it. It serves no hidden file, and no file that a link
in that folder points to outside it. Because `filesystem:read` is checked only at mint time, an
issued URL remains valid until it expires even if the session or grant is revoked.
