import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import CoordinatorHandoffs from "./Migrations/PutmanCode/001_CoordinatorHandoffs.ts";
import CoordinatorQueue from "./Migrations/PutmanCode/002_CoordinatorQueue.ts";
import CoordinatorTeam from "./Migrations/PutmanCode/003_CoordinatorTeam.ts";
import ProjectSecondBrain from "./Migrations/PutmanCode/004_ProjectSecondBrain.ts";
import DropCoordinator from "./Migrations/PutmanCode/005_DropCoordinator.ts";
import SecondBrainNotes from "./Migrations/PutmanCode/006_SecondBrainNotes.ts";
import EngineeringPlaybook from "./Migrations/PutmanCode/007_EngineeringPlaybook.ts";
import People from "./Migrations/PutmanCode/008_People.ts";
import HelpRequests from "./Migrations/PutmanCode/009_HelpRequests.ts";
import ShipEvents from "./Migrations/PutmanCode/010_ShipEvents.ts";
import DropSecondBrain from "./Migrations/PutmanCode/011_DropSecondBrain.ts";
import FreeTeammates from "./Migrations/PutmanCode/013_FreeTeammates.ts";
import ThreadPersonTags from "./Migrations/PutmanCode/012_ThreadPersonTags.ts";

/**
 * PutmanCode's own schema changes keep a separate ledger. The upstream migrator runs only ids
 * above the highest it has recorded and rejects recorded names it does not expect, so fork ids
 * in its ledger would block or skip upstream's next migrations after a merge.
 */
const PUTMANCODE_MIGRATIONS_TABLE = "putmancode_migrations";

const putmanCodeMigrationEntries = [
  [1, "CoordinatorHandoffs", CoordinatorHandoffs],
  [2, "CoordinatorQueue", CoordinatorQueue],
  [3, "CoordinatorTeam", CoordinatorTeam],
  [4, "ProjectSecondBrain", ProjectSecondBrain],
  [5, "DropCoordinator", DropCoordinator],
  [6, "SecondBrainNotes", SecondBrainNotes],
  [7, "EngineeringPlaybook", EngineeringPlaybook],
  [8, "People", People],
  [9, "HelpRequests", HelpRequests],
  [10, "ShipEvents", ShipEvents],
  [11, "DropSecondBrain", DropSecondBrain],
  [12, "ThreadPersonTags", ThreadPersonTags],
  [13, "FreeTeammates", FreeTeammates],
] as const;

export const putmanCodeMigrationManifest = putmanCodeMigrationEntries.map(
  ([id, name]) => [id, name] as const,
);

const latestPutmanCodeMigrationId = Math.max(...putmanCodeMigrationEntries.map(([id]) => id));

// Builds through Beta 15 recorded these in the upstream ledger.
const adoptedUpstreamMigrations = [
  [100, "CoordinatorHandoffs", 1],
  [101, "CoordinatorQueue", 2],
  [102, "CoordinatorTeam", 3],
  [103, "ProjectSecondBrain", 4],
] as const;

const tableExists = Effect.fn("PutmanCodeMigrations.tableExists")(function* (name: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${name}`;
  return rows.length > 0;
});

const legacyUpstreamRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* tableExists("effect_sql_migrations"))) return [];
  const rows = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
    readonly created_at: string;
  }>`SELECT migration_id, name, created_at FROM effect_sql_migrations WHERE migration_id IN (100, 101, 102, 103)`;
  return adoptedUpstreamMigrations.flatMap(([upstreamId, name, id]) => {
    const row = rows.find((candidate) => candidate.migration_id === upstreamId);
    return row?.name === name ? [{ upstreamId, id, name, createdAt: row.created_at }] : [];
  });
});

/** True when the fork ledger needs adopting or has migrations this build has not run. */
export const hasPendingPutmanCodeMigrations = Effect.fn("hasPendingPutmanCodeMigrations")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    if ((yield* legacyUpstreamRows).length > 0) return true;
    if (!(yield* tableExists(PUTMANCODE_MIGRATIONS_TABLE))) return true;
    const [row] = yield* sql<{
      readonly latestId: number | null;
    }>`SELECT MAX(migration_id) AS latestId FROM ${sql(PUTMANCODE_MIGRATIONS_TABLE)}`;
    return (row?.latestId ?? 0) < latestPutmanCodeMigrationId;
  },
);

/** Moves fork migrations recorded by earlier builds out of the upstream ledger, once. */
export const adoptPutmanCodeMigrations = Effect.fn("adoptPutmanCodeMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const legacy = yield* legacyUpstreamRows;
  if (legacy.length === 0) return;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`CREATE TABLE IF NOT EXISTS ${sql(PUTMANCODE_MIGRATIONS_TABLE)} (
        migration_id integer PRIMARY KEY NOT NULL,
        created_at datetime NOT NULL DEFAULT current_timestamp,
        name VARCHAR(255) NOT NULL
      )`;
      for (const { upstreamId, id, name, createdAt } of legacy) {
        yield* sql`INSERT OR IGNORE INTO ${sql(PUTMANCODE_MIGRATIONS_TABLE)} (migration_id, created_at, name)
          VALUES (${id}, ${createdAt}, ${name})`;
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = ${upstreamId} AND name = ${name}`;
      }
    }),
  );
});

const run = Migrator.make({});

export const runPutmanCodeMigrations = Effect.fn("runPutmanCodeMigrations")(function* () {
  return yield* run({
    loader: Migrator.fromRecord(
      Object.fromEntries(
        putmanCodeMigrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
      ),
    ),
    table: PUTMANCODE_MIGRATIONS_TABLE,
  });
});
