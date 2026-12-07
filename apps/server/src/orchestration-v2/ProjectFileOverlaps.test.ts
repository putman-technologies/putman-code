import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  type Project,
  type VcsStatusLocalResult,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import { findFileOverlaps, readProjectFileOverlaps } from "./ProjectFileOverlaps.ts";

it("matches relative paths across worktrees, normalizes renamed paths and refuses outside paths", () => {
  const a = ThreadId.make("a"),
    b = ThreadId.make("b"),
    win = ThreadId.make("win");
  const thread = (id: ThreadId, root: string) => ({ id, root, title: String(id) });
  const matches = findFileOverlaps(
    [thread(a, "/p"), thread(b, "/wt"), thread(win, "C:\\work")],
    [
      { thread_id: a, path: "/p/src/app.ts" },
      { thread_id: a, path: "src/./app.ts" },
      { thread_id: b, path: "src/app.ts" },
      { thread_id: win, path: "C:\\work\\src\\app.ts" },
      { thread_id: a, path: "../escape" },
      { thread_id: b, path: "../escape" },
      { thread_id: "other", path: "src/app.ts" },
    ],
  );
  assert.deepEqual(matches, [
    {
      path: "src/app.ts",
      threads: [
        { id: a, title: "a" },
        { id: b, title: "b" },
        { id: win, title: "win" },
      ],
    },
  ]);
});

it.effect("joins recorded edits with uncommitted files from each chat's own worktree", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const projectId = ProjectId.make("project:overlaps");
    const shell = (id: string, worktreePath: string | null) =>
      ({
        id: ThreadId.make(id),
        projectId,
        title: id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
        archivedAt: null,
        deletedAt: null,
        worktreePath,
      }) as unknown as OrchestrationV2ThreadShell;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
      )
      VALUES (
        'edit-1', 'checkout', NULL, 1, 'file_change', 'completed', '2026-12-01T00:00:00.000Z',
        '{"changes":[{"path":"src/app.ts"}]}'
      )
    `;
    const checkouts: string[] = [];
    const overlaps = yield* readProjectFileOverlaps(
      projectId,
      sql,
      {
        getById: () =>
          Effect.succeedSome({ workspaceRoot: "/repo", archivedAt: null } as unknown as Project),
      },
      {
        getShellSnapshot: () =>
          Effect.succeed({
            threads: [shell("checkout", null), shell("one", "/wt/one"), shell("two", "/wt/two")],
          } as unknown as OrchestrationV2ThreadShellSnapshot),
      },
      (cwd) => {
        checkouts.push(cwd);
        return Effect.succeed({
          workingTree: {
            files: [{ path: cwd === "/wt/one" ? "src/app.ts" : "migrations/100.sql" }],
          },
        } as unknown as VcsStatusLocalResult);
      },
    );
    assert.deepEqual(checkouts.toSorted(), ["/wt/one", "/wt/two"]);
    assert.deepEqual(overlaps, [
      {
        path: "src/app.ts",
        threads: [
          { id: ThreadId.make("checkout"), title: "checkout" },
          { id: ThreadId.make("one"), title: "one" },
        ],
      },
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
