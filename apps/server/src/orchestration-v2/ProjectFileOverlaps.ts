// oxlint-disable-next-line effecttsgo/node-builtin-import -- Thread paths can use Windows or POSIX syntax on the same host.
import * as NodePath from "node:path";
import {
  isListedThreadLineage,
  ProjectFileOverlapsError,
  type FileOverlap,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Projects from "../project/ProjectService.ts";
import type { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import type { ThreadManagementServiceShape } from "./ThreadManagementService.ts";

type ReadCheckout = VcsStatusBroadcaster["Service"]["getLocalStatus"];
const encodeStrings = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const isOverlapsError = Schema.is(ProjectFileOverlapsError);

/** Paths are compared relative to each chat's own checkout, so worktrees of one repo line up. */
export function findFileOverlaps(
  threads: readonly { id: ThreadId; title: string; root: string }[],
  edits: readonly { thread_id: string; path: string }[],
): FileOverlap[] {
  const byId = new Map(threads.map((t) => [String(t.id), t]));
  const byPath = new Map<string, Map<ThreadId, { id: ThreadId; title: string }>>();
  for (const edit of edits) {
    const thread = byId.get(edit.thread_id);
    if (!thread || !edit.path) continue;
    const pathApi = /^[a-z]:[\\/]/i.test(thread.root) ? NodePath.win32 : NodePath.posix;
    const path = pathApi
      .relative(thread.root, pathApi.resolve(thread.root, edit.path))
      .split(pathApi.sep)
      .join("/");
    if (!path || path === ".." || path.startsWith("../") || pathApi.isAbsolute(path)) continue;
    const owners = byPath.get(path) ?? new Map();
    owners.set(thread.id, { id: thread.id, title: thread.title });
    byPath.set(path, owners);
  }
  return Array.from(byPath, ([path, owners]) => ({ path, threads: Array.from(owners.values()) }))
    .filter((row) => row.threads.length > 1)
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Files that two or more unsettled chats in the project changed, in turns or in their checkout. */
export const readProjectFileOverlaps = Effect.fn("ProjectFileOverlaps.read")(
  function* (
    projectId: ProjectId,
    sql: SqlClient.SqlClient,
    projects: Pick<Projects.ProjectService["Service"], "getById">,
    threads: Pick<ThreadManagementServiceShape, "getShellSnapshot">,
    readCheckout: ReadCheckout,
  ) {
    const project = Option.getOrNull(yield* projects.getById(projectId));
    if (!project || project.archivedAt)
      return yield* new ProjectFileOverlapsError({ message: "Choose an active project." });
    const snapshot = yield* threads.getShellSnapshot({
      projectId,
      location: "active",
      unsettledOnly: true,
    });
    const active = snapshot.threads.filter(
      (t) =>
        t.projectId === projectId &&
        isListedThreadLineage(t.lineage) &&
        !t.archivedAt &&
        !t.deletedAt,
    );
    if (active.length < 2) return [];
    const root = project.workspaceRoot;
    const ids = encodeStrings(active.map((t) => t.id));
    // Only project paths leave SQLite. Large command output and patch bodies stay on the server.
    const edits = yield* sql<{ thread_id: string; path: string }>`
 WITH active(id) AS (SELECT value FROM json_each(${ids})),
 edits AS (SELECT thread_id,payload_json FROM orchestration_v2_projection_turn_items
 WHERE thread_id IN active AND type='file_change' AND status NOT IN ('failed','cancelled'))
 SELECT c.thread_id,json_extract(f.value,'$.path') AS path FROM orchestration_v2_projection_checkpoints c,
 json_each(c.payload_json,'$.files') f WHERE thread_id IN active AND c.status='ready'
 UNION SELECT thread_id,json_extract(payload_json,'$.fileName') FROM edits
 UNION SELECT thread_id,json_extract(f.value,'$.path') FROM edits,json_each(payload_json,'$.changes') f
 UNION SELECT thread_id,json_extract(f.value,'$.oldPath') FROM edits,json_each(payload_json,'$.changes') f`;
    // A shared checkout's uncommitted files cannot be attributed to one chat.
    const owned = active.filter(
      (t) =>
        t.worktreePath &&
        t.worktreePath !== root &&
        active.filter((peer) => peer.worktreePath === t.worktreePath).length === 1,
    );
    const local = yield* Effect.forEach(
      owned,
      (t) =>
        readCheckout(t.worktreePath!).pipe(
          Effect.timeout("3 seconds"),
          Effect.map((status) =>
            status.workingTree.files.map((f) => ({ thread_id: t.id, path: f.path })),
          ),
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: 2 },
    );
    return findFileOverlaps(
      active.map((t) => ({ id: t.id, title: t.title, root: t.worktreePath ?? root })),
      [...edits, ...local.flat()],
    );
  },
  Effect.mapError((cause) =>
    isOverlapsError(cause)
      ? cause
      : new ProjectFileOverlapsError({ message: "Overlapping files could not be read." }),
  ),
);
