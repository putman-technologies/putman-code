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

const openProject = Effect.fn("AgentOrchestrator.openProject")(function* (projectId: ProjectId) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner;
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
  const local = path.join(yield* HostProcess.HomeDirectory, ".local", "bin", "ao");
  const command = (yield* fs.exists(local).pipe(Effect.orElseSucceed(() => false))) ? local : "ao";
  const run = (args: readonly string[]) =>
    runner.run({ command, args, timeout: "45 seconds", maxOutputBytes: 2 * 1024 * 1024 }).pipe(
      Effect.mapError((e) =>
        failure(
          e._tag === "ProcessSpawnError"
            ? "Install the ao CLI for the user running this PutmanCode server."
            : "The CLI did not finish. Refresh sessions before retrying.",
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

export const overview = Effect.fn("AgentOrchestrator.overview")(function* (projectId: ProjectId) {
  const project = yield* openProject(projectId);
  if (!project.id) return { registered: false, sessions: [] };
  const result = yield* readJson(
    sessionList,
    yield* project.run(["session", "ls", "--all", "--project", project.id, "--json"]),
  );
  const sessions = (result.data ?? [])
    .filter((s) => s.projectId === project.id)
    .map((s) => ({
      id: s.id,
      name: s.displayName || s.id,
      role: s.role,
      status: s.status || "unknown",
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
  if (!action.name.trim() || !action.prompt.trim() || /\u0000/.test(action.name + action.prompt))
    return yield* failure("Enter a session name and a task brief.");
  yield* project.run([
    "spawn",
    "--kind",
    "orchestrator",
    "--project",
    project.id,
    "--permission",
    "default",
    "--name",
    action.name.trim(),
    "--prompt",
    action.prompt.trim(),
  ]);
});
