import * as Context from "effect/Context";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { PersonId, ProjectId, ThreadId } from "@t3tools/contracts";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type ShipEventsRepositoryError,
} from "./Errors.ts";

/** A row as stored; the service decodes `payloadJson` into the merge or deploy fields. */
const ShipEventRecord = Schema.Struct({
  eventId: Schema.String,
  threadId: ThreadId,
  projectId: ProjectId,
  kind: Schema.Literals(["merged", "deploy"]),
  actorPersonId: Schema.NullOr(PersonId),
  payloadJson: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ShipEventRecord = typeof ShipEventRecord.Type;

const ShipThreadRecord = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  createdByPersonId: Schema.NullOr(PersonId),
});
export type ShipThreadRecord = typeof ShipThreadRecord.Type;

export class ShipEventsRepository extends Context.Service<
  ShipEventsRepository,
  {
    /** Oldest first. */
    readonly listEvents: Effect.Effect<ReadonlyArray<ShipEventRecord>, ShipEventsRepositoryError>;
    /** Inserts the event, or replaces the one with the same id. */
    readonly save: (event: ShipEventRecord) => Effect.Effect<void, ShipEventsRepositoryError>;
    /** A thread that is not deleted, with who started it (null: the owner). */
    readonly thread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<ShipThreadRecord>, ShipEventsRepositoryError>;
  }
>()("t3/persistence/ShipEvents/ShipEventsRepository") {}

function toSqlOrDecodeError(operation: string) {
  return (cause: unknown): ShipEventsRepositoryError =>
    Schema.isSchemaError(cause)
      ? PersistenceDecodeError.fromSchemaError(`ShipEventsRepository.${operation}:decode`, cause)
      : new PersistenceSqlError({ operation: `ShipEventsRepository.${operation}:query`, cause });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const listRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ShipEventRecord,
    execute: () => sql`
      SELECT
        event_id AS "eventId",
        thread_id AS "threadId",
        project_id AS "projectId",
        kind AS "kind",
        actor_person_id AS "actorPersonId",
        payload_json AS "payloadJson",
        created_at AS "createdAt",
        updated_at AS "updatedAt"
      FROM ship_events
      ORDER BY created_at ASC, event_id ASC
    `,
  });

  const saveRow = SqlSchema.void({
    Request: ShipEventRecord,
    execute: (event) => sql`
      INSERT INTO ship_events (
        event_id, thread_id, project_id, kind, actor_person_id, payload_json, created_at,
        updated_at
      ) VALUES (
        ${event.eventId}, ${event.threadId}, ${event.projectId}, ${event.kind},
        ${event.actorPersonId}, ${event.payloadJson}, ${event.createdAt}, ${event.updatedAt}
      )
      ON CONFLICT (event_id) DO UPDATE SET
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `,
  });

  const threadRows = SqlSchema.findAll({
    Request: ThreadId,
    Result: ShipThreadRecord,
    execute: (threadId) => sql`
      SELECT
        thread_id AS "threadId",
        project_id AS "projectId",
        json_extract(payload_json, '$.createdByPersonId') AS "createdByPersonId"
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
    `,
  });

  return ShipEventsRepository.of({
    listEvents: listRows(undefined).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toSqlOrDecodeError("listEvents")),
    ),
    save: Effect.fn("ShipEventsRepository.save")(function* (event) {
      return yield* saveRow(event).pipe(Effect.mapError(toSqlOrDecodeError("save")));
    }),
    thread: Effect.fn("ShipEventsRepository.thread")(function* (threadId) {
      const rows = yield* threadRows(threadId).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(toSqlOrDecodeError("thread")),
      );
      return Option.fromUndefinedOr(rows[0]);
    }),
  });
});

export const layer = Layer.effect(ShipEventsRepository, make);
