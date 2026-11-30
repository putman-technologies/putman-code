import {
  type AgentOrchestratorAction,
  type ProjectId,
  WorkspacePageError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ProcessRunner } from "../processRunner.ts";

const failure = (message: string) => new WorkspacePageError({ message });
const projectList = Schema.Struct({
  projects: Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.String }))),
});
const detail = Schema.Struct({
  project: Schema.Struct({ id: Schema.String, path: Schema.String }),
});
const sessionList = Schema.Struct({
  data: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        projectId: Schema.String,
        role: Schema.String,
        displayName: Schema.optionalKey(Schema.String),
        status: Schema.optionalKey(Schema.String),
        harness: Schema.optionalKey(Schema.String),
        isTerminated: Schema.optionalKey(Schema.Boolean),
        provisionState: Schema.optionalKey(Schema.String),
        branch: Schema.optionalKey(Schema.String),
        prs: Schema.optionalKey(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                number: Schema.Int,
                ci: Schema.optionalKey(Schema.String),
                review: Schema.optionalKey(Schema.String),
              }),
            ),
          ),
        ),
      }),
    ),
  ),
});
function readJson<S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  json: string,
) {
  return Schema.decodeEffect(Schema.fromJsonString(schema))(json).pipe(
    Effect.mapError(() =>
      failure("The Agent Orchestrator CLI returned an unsupported response. Check its version."),
    ),
  );
}

const aoCli = Effect.fn("AgentOrchestrator.cli")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner;
  const local = path.join(yield* HostProcess.HomeDirectory, ".local", "bin", "ao");
  const command = (yield* fs.exists(local).pipe(Effect.orElseSucceed(() => false))) ? local : "ao";
  const run = (args: readonly string[]) =>
    runner
      .run({
        command,
        args,
        timeout: args[0] === "spawn" ? "3 minutes" : "45 seconds",
        maxOutputBytes: 2 * 1024 * 1024,
      })
      .pipe(
        Effect.mapError((e) =>
          failure(
            e._tag === "ProcessSpawnError"
              ? "Install the ao CLI for the user running this PutmanCode server."
              : args[0] === "spawn" && e._tag === "ProcessTimeoutError"
                ? "Launch confirmation timed out. Open the session if it appears in the sidebar and check the conversation before starting another."
                : args[0] === "send"
                  ? "Message delivery could not be confirmed. Refresh the chat before retrying."
                  : "Could not read the CLI response. Refresh before retrying.",
          ),
        ),
        Effect.flatMap((result) => {
          if (result.code === 0) return Effect.succeed(result.stdout);
          if (
            /daemon is not running|running\.json|connection refused|cannot reach.*daemon/i.test(
              result.stderr,
            )
          )
            return Effect.fail(
              failure("Start the Agent Orchestrator daemon on this server, then refresh."),
            );
          if (args[0] === "send")
            return Effect.fail(
              failure(
                "Delivery could not be confirmed. Check the conversation before sending again.",
              ),
            );
          if (args.includes("--transcript") && /Terminal UI mode/i.test(result.stderr))
            return Effect.fail(
              failure(
                "This session uses Terminal UI mode. Its conversation is available in the Agent Orchestrator terminal.",
              ),
            );
          if (args[0] === "spawn")
            return Effect.fail(
              failure(
                "The session could not be started. Check the project's agent sign-in and default branch on this server, then refresh sessions.",
              ),
            );
          if (args[0] === "project" && args[1] === "add")
            return Effect.fail(
              failure(
                "Registration failed. Check that the selected folder is a Git repository and refresh.",
              ),
            );
          return Effect.fail(
            failure("Could not read Agent Orchestrator. Check the daemon on the selected server."),
          );
        }),
      );
  return run;
});

const openProject = Effect.fn("AgentOrchestrator.openProject")(function* (projectId: ProjectId) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const run = yield* aoCli();
  const [project] = yield* sql<{
    workspace_root: string;
    title: string;
  }>`SELECT workspace_root, title FROM projection_projects WHERE project_id = ${projectId} AND deleted_at IS NULL`.pipe(
    Effect.mapError(() => failure("Could not load this PutmanCode project.")),
  );
  if (!project) return yield* failure("This project is no longer available.");
  const root = yield* fs
    .realPath(project.workspace_root)
    .pipe(
      Effect.mapError(() => failure("This project folder is unavailable on the selected server.")),
    );
  const { projects } = yield* readJson(projectList, yield* run(["project", "ls", "--json"]));
  // List summaries have no path in v0.15.8. Resolve identities on the server, including symlinked checkouts.
  const matches = yield* Effect.forEach(
    projects ?? [],
    ({ id }) =>
      Effect.gen(function* () {
        const { project: candidate } = yield* readJson(
          detail,
          yield* run(["project", "get", "--json", "--", id]),
        );
        if (!candidate.path || candidate.id !== id) return null;
        const directory = yield* fs
          .realPath(candidate.path)
          .pipe(Effect.orElseSucceed(() => undefined));
        return directory === root ? id : null;
      }),
    { concurrency: 4 },
  );
  if (matches.filter(Boolean).length > 1)
    return yield* failure(
      "More than one AO project uses this folder. Resolve the duplicate on the server and refresh.",
    );
  return { root, title: project.title, id: matches.find((id) => id !== null), run };
});

function sessionStatus(s: { provisionState?: string; status?: string }) {
  return s.provisionState === "failed" || s.provisionState === "provisioning"
    ? s.provisionState
    : s.status || "unknown";
}

// Fetch one session inventory per environment; resolve only repositories with active sessions.
export const directory = Effect.fn("AgentOrchestrator.directory")(function* () {
  const run = yield* aoCli();
  const fs = yield* FileSystem.FileSystem;
  const sql = yield* SqlClient.SqlClient;
  const sessions =
    (yield* readJson(sessionList, yield* run(["session", "ls", "--all", "--json"]))).data ?? [];
  const active = sessions.filter((s) => !s.isTerminated);
  if (active.length === 0) return [];
  const projects = yield* sql<{
    project_id: ProjectId;
    workspace_root: string;
  }>`SELECT project_id, workspace_root FROM projection_projects WHERE deleted_at IS NULL`.pipe(
    Effect.mapError(() => failure("Could not load projects.")),
  );
  const real = (root: string) => fs.realPath(root).pipe(Effect.orElseSucceed(() => null));
  const byPath = new Map(
    yield* Effect.forEach(
      projects,
      (p) => Effect.map(real(p.workspace_root), (path) => [path, p.project_id] as const),
      { concurrency: 4 },
    ),
  );
  const matches = new Map(
    yield* Effect.forEach(
      [...new Set(active.map((s) => s.projectId))],
      (id) =>
        Effect.gen(function* () {
          const { project } = yield* readJson(
            detail,
            yield* run(["project", "get", "--json", "--", id]),
          );
          const path = project.id === id ? yield* real(project.path) : null;
          return [id, path ? byPath.get(path) : undefined] as const;
        }),
      { concurrency: 4 },
    ),
  );
  return active.flatMap((s) => {
    const projectId = matches.get(s.projectId);
    return projectId
      ? [
          {
            projectId,
            id: s.id,
            name: s.displayName || s.id,
            role: s.role,
            agent: s.harness || "",
            status: sessionStatus(s),
          },
        ]
      : [];
  });
});

const sessionHeader = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  provisionState: Schema.optionalKey(Schema.String),
});
const chatReply = Schema.Struct({
  session: sessionHeader,
  transcript: Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        sequence: Schema.Int,
        role: Schema.optionalKey(Schema.String),
        text: Schema.optionalKey(Schema.String),
      }),
    ),
    next: Schema.optionalKey(Schema.Struct({ before: Schema.Int })),
  }),
});
export const conversation = Effect.fn("AgentOrchestrator.conversation")(function* (
  projectId: ProjectId,
  sessionId: string,
  before?: number,
) {
  const project = yield* openProject(projectId);
  if (!project.id) return yield* failure("This project is not registered.");
  const reply = yield* readJson(
    chatReply,
    yield* project.run([
      "session",
      "get",
      "--project",
      project.id,
      "--transcript",
      "40",
      "--cap",
      "8000",
      "--json",
      ...(before ? ["--before", String(before)] : []),
      "--",
      sessionId,
    ]),
  );
  if (reply.session.projectId !== project.id || reply.session.id !== sessionId)
    return yield* failure("Session does not belong to this project.");
  return {
    name: reply.session.displayName || sessionId,
    status: sessionStatus(reply.session),
    mode: reply.session.mode ?? "chat",
    before: reply.transcript.next?.before ?? null,
    messages: reply.transcript.entries.flatMap((e) =>
      e.kind === "message" && e.text
        ? [{ sequence: e.sequence, role: e.role || "agent", text: e.text }]
        : [],
    ),
  };
});

export const overview = Effect.fn("AgentOrchestrator.overview")(function* (projectId: ProjectId) {
  const project = yield* openProject(projectId);
  if (!project.id) return { registered: false, sessions: [] };
  const result = yield* readJson(
    sessionList,
    yield* project.run(["session", "ls", "--all", "--project", project.id, "--json"]),
  );
  const sessions = (result.data ?? [])
    .filter((s) => !s.isTerminated && s.projectId === project.id)
    .map((s) => ({
      id: s.id,
      name: s.displayName || s.id,
      role: s.role,
      status: sessionStatus(s),
      branch: s.branch ?? "",
      pullRequests: s.prs ?? [],
    }));
  return { registered: true, sessions };
});

export const act = Effect.fn("AgentOrchestrator.act")(function* (
  projectId: ProjectId,
  action: AgentOrchestratorAction,
) {
  const project = yield* openProject(projectId);
  if (action.kind === "register") {
    if (!project.id)
      yield* project.run(["project", "add", "--path", project.root, "--name", project.title]);
    return;
  }
  if (!project.id) return yield* failure("Register this project with AO first.");
  if (action.kind === "message") {
    if (!action.text.trim() || action.text.includes("\u0000"))
      return yield* failure("Enter a message.");
    const { session } = yield* readJson(
      Schema.Struct({ session: sessionHeader }),
      yield* project.run([
        "session",
        "get",
        "--project",
        project.id,
        "--json",
        "--",
        action.sessionId,
      ]),
    );
    if (session.id !== action.sessionId || session.projectId !== project.id)
      return yield* failure("Session does not belong to this project.");
    yield* project.run(["send", "--session", session.id, "--message", action.text]);
    return;
  }
  if (!action.name.trim() || !action.prompt.trim() || /\u0000/.test(action.name + action.prompt))
    return yield* failure("Enter a session name and a task brief.");
  yield* project.run([
    "spawn",
    "--kind",
    "orchestrator",
    "--project",
    project.id,
    "--mode",
    "chat",
    "--permission",
    "default",
    "--name",
    action.name.trim(),
    "--prompt",
    action.prompt.trim(),
  ]);
});
