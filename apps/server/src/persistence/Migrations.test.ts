import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import {
  BUILD_MIGRATION_HEAD,
  checkMigrationHistory,
  migrationManifest,
  runMigrations,
} from "./Migrations.ts";
import CoordinatorHandoffs from "./Migrations/PutmanCode/001_CoordinatorHandoffs.ts";
import CoordinatorQueue from "./Migrations/PutmanCode/002_CoordinatorQueue.ts";
import CoordinatorTeam from "./Migrations/PutmanCode/003_CoordinatorTeam.ts";
import ProjectSecondBrain from "./Migrations/PutmanCode/004_ProjectSecondBrain.ts";
import { putmanCodeMigrationManifest } from "./PutmanCodeMigrations.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = BUILD_MIGRATION_HEAD + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const putmanCodeHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM putmancode_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps,
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps PutmanCode migrations out of the upstream ledger", () =>
    Effect.gen(function* () {
      yield* runMigrations();

      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* putmanCodeHistory, putmanCodeMigrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adopts PutmanCode migrations an earlier build recorded as upstream ids", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 99 });
      // Builds through Beta 15 ran the fork migrations as upstream ids 100-103.
      for (const migration of [
        CoordinatorHandoffs,
        CoordinatorQueue,
        CoordinatorTeam,
        ProjectSecondBrain,
      ]) {
        yield* migration;
      }
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (100, 'CoordinatorHandoffs'), (101, 'CoordinatorQueue'),
          (102, 'CoordinatorTeam'), (103, 'ProjectSecondBrain')
      `;

      yield* runMigrations();

      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* putmanCodeHistory, putmanCodeMigrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the removed coordinator's tables and indexes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // As Beta 15 left it: coordinator tables with rows, fork migrations under upstream ids.
      yield* runMigrations({ toMigrationInclusive: 99 });
      for (const migration of [
        CoordinatorHandoffs,
        CoordinatorQueue,
        CoordinatorTeam,
        ProjectSecondBrain,
      ]) {
        yield* migration;
      }
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (100, 'CoordinatorHandoffs'), (101, 'CoordinatorQueue'),
          (102, 'CoordinatorTeam'), (103, 'ProjectSecondBrain')
      `;
      yield* sql`INSERT INTO coordinator_handoffs (message_id, project_id) VALUES ('handoff:1', 'p')`;

      yield* runMigrations();

      assert.deepStrictEqual(
        yield* sql`SELECT type, name FROM sqlite_master WHERE name LIKE 'coordinator%'`,
        [],
      );
      assert.deepStrictEqual(yield* putmanCodeHistory, putmanCodeMigrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops Second Brain's triggers, views and tables but keeps its project column", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // As Beta 15 left it: a project with Second Brain on and saved history.
      yield* runMigrations({ toMigrationInclusive: 99 });
      for (const migration of [
        CoordinatorHandoffs,
        CoordinatorQueue,
        CoordinatorTeam,
        ProjectSecondBrain,
      ]) {
        yield* migration;
      }
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (100, 'CoordinatorHandoffs'), (101, 'CoordinatorQueue'),
          (102, 'CoordinatorTeam'), (103, 'ProjectSecondBrain')
      `;
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at,second_brain_enabled)
        VALUES('p','p','/repo','[]','1','1',1)`;
      yield* sql`INSERT INTO second_brain_entries(project_id,kind,source_id,thread_id,recorded_at,body,files_json)
        VALUES('p','user','message','thread','1','private','[]')`;

      yield* runMigrations();

      assert.deepStrictEqual(
        yield* sql`SELECT type, name FROM sqlite_master WHERE name LIKE 'second_brain%' OR name LIKE 'brain%'`,
        [],
      );
      // Older builds still select and insert it.
      assert.deepStrictEqual(
        yield* sql`SELECT second_brain_enabled FROM projection_projects WHERE project_id = 'p'`,
        [{ second_brain_enabled: 1 }],
      );
      assert.deepStrictEqual(yield* putmanCodeHistory, putmanCodeMigrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("logs a migration run when only the PutmanCode ledger is pending", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      // As if this build added a fork migration while upstream's ledger is already current.
      // The newest one: the ledger counts as current from its highest id.
      yield* sql`DELETE FROM putmancode_migrations WHERE migration_id = 13`;
      yield* sql`DROP TABLE free_teammates`;
      const messages: Array<string> = [];
      const logger = Logger.make((options) => {
        messages.push(String(options.message));
      });

      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
        ),
        [],
      );

      assert.include(messages, DATABASE_MIGRATIONS_STARTED_MESSAGE);
      assert.include(messages, DATABASE_MIGRATIONS_FINISHED_MESSAGE);
      assert.isBelow(
        messages.indexOf(DATABASE_MIGRATIONS_STARTED_MESSAGE),
        messages.indexOf(DATABASE_MIGRATIONS_FINISHED_MESSAGE),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* putmanCodeHistory, putmanCodeMigrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps teammates free only on a server that had people before Stoke Plus", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const upgraded = Effect.fn(function* (removedAt: string | null) {
        yield* runMigrations();
        yield* sql`DELETE FROM putmancode_migrations WHERE migration_id = 13`;
        yield* sql`DROP TABLE free_teammates`;
        yield* sql`DELETE FROM people`;
        yield* sql`INSERT INTO people (person_id, name, role, created_at, removed_at)
          VALUES ('sam', 'Sam', 'member', '2026-12-01T00:00:00.000Z', ${removedAt})`;
        yield* runMigrations();
        return (yield* sql`SELECT since FROM free_teammates`).length;
      });
      assert.strictEqual(yield* upgraded(null), 1);
      assert.strictEqual(yield* upgraded("2026-12-02T00:00:00.000Z"), 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it("accepts a Beta 15 history before its PutmanCode rows are adopted", () => {
    // Read-only checks (startup, WAL check, service preflight) run before runMigrations adopts them.
    const recorded = [
      ...migrationManifest.filter(([id]) => id <= 99).map(([id, name]) => ({ id, name })),
      { id: 100, name: "CoordinatorHandoffs" },
      { id: 101, name: "CoordinatorQueue" },
      { id: 102, name: "CoordinatorTeam" },
      { id: 103, name: "ProjectSecondBrain" },
    ];
    const result = checkMigrationHistory(recorded);

    assert.isUndefined(result.reason);
    assert.strictEqual(result.latest, 99);
    assert.isFalse(result.preview);
  });

  it.effect("rejects unknown migrations but permits a lower partial target", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      const failure = yield* Effect.flip(runMigrations());
      assert.equal(failure._tag, "MigrationError");
      assert.include(failure.message, `${newerMigrationId}_NewerV2Migration`);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips image bytes stored before #49136 from tool rows with a viewedImagePath", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.isUndefined(source.data);
      assert.strictEqual(source.sizeBytes, 3072);
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
