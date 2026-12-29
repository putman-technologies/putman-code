import * as Context from "effect/Context";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { HelpEntryKind, HelpEntryVia, PersonId, ProjectId, ThreadId } from "@t3tools/contracts";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type HelpEntriesRepositoryError,
} from "./Errors.ts";

const HelpEntryRecord = Schema.Struct({
  entryId: Schema.String,
  threadId: ThreadId,
  projectId: ProjectId,
  kind: HelpEntryKind,
  authorPersonId: Schema.NullOr(PersonId),
  via: HelpEntryVia,
  body: Schema.String,
  createdAt: Schema.String,
});
export type HelpEntryRecord = typeof HelpEntryRecord.Type;

const HelpThreadRecord = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  createdByPersonId: Schema.NullOr(PersonId),
});
export type HelpThreadRecord = typeof HelpThreadRecord.Type;

export class HelpEntriesRepository extends Context.Service<
  HelpEntriesRepository,
  {
    /** Oldest first. */
    readonly listEntries: Effect.Effect<ReadonlyArray<HelpEntryRecord>, HelpEntriesRepositoryError>;
    readonly insert: (entry: HelpEntryRecord) => Effect.Effect<void, HelpEntriesRepositoryError>;
    /** A thread that is not deleted, with who started it (null: the owner). */
    readonly thread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<HelpThreadRecord>, HelpEntriesRepositoryError>;
  }
>()("t3/persistence/HelpEntries/HelpEntriesRepository") {}

function toSqlOrDecodeError(operation: string) {
  return (cause: unknown): HelpEntriesRepositoryError =>
    Schema.isSchemaError(cause)
      ? PersistenceDecodeError.fromSchemaError(`HelpEntriesRepository.${operation}:decode`, cause)
      : new PersistenceSqlError({ operation: `HelpEntriesRepository.${operation}:query`, cause });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const listRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: HelpEntryRecord,
    execute: () => sql`
      SELECT
        entry_id AS "entryId",
        thread_id AS "threadId",
        project_id AS "projectId",
        kind AS "kind",
        author_person_id AS "authorPersonId",
        via AS "via",
        body AS "body",
        created_at AS "createdAt"
      FROM help_entries
      ORDER BY created_at ASC, entry_id ASC
    `,
  });

  const insertRow = SqlSchema.void({
    Request: HelpEntryRecord,
    execute: (entry) => sql`
      INSERT INTO help_entries (
        entry_id, thread_id, project_id, kind, author_person_id, via, body, created_at
      ) VALUES (
        ${entry.entryId}, ${entry.threadId}, ${entry.projectId}, ${entry.kind},
        ${entry.authorPersonId}, ${entry.via}, ${entry.body}, ${entry.createdAt}
      )
    `,
  });

  const threadRows = SqlSchema.findAll({
    Request: ThreadId,
    Result: HelpThreadRecord,
    execute: (threadId) => sql`
      SELECT
        thread_id AS "threadId",
        project_id AS "projectId",
        title AS "title",
        json_extract(payload_json, '$.createdByPersonId') AS "createdByPersonId"
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
    `,
  });

  return HelpEntriesRepository.of({
    listEntries: listRows(undefined).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toSqlOrDecodeError("listEntries")),
    ),
    insert: Effect.fn("HelpEntriesRepository.insert")(function* (entry) {
      return yield* insertRow(entry).pipe(Effect.mapError(toSqlOrDecodeError("insert")));
    }),
    thread: Effect.fn("HelpEntriesRepository.thread")(function* (threadId) {
      const rows = yield* threadRows(threadId).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(toSqlOrDecodeError("thread")),
      );
      return Option.fromUndefinedOr(rows[0]);
    }),
  });
});

export const layer = Layer.effect(HelpEntriesRepository, make);
