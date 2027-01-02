import * as Context from "effect/Context";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { PersonId, ProjectId, ThreadId } from "@t3tools/contracts";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type PeopleRepositoryError,
} from "./Errors.ts";

const PersonRecord = Schema.Struct({
  personId: PersonId,
  name: Schema.String,
  email: Schema.NullOr(Schema.String),
  createdAt: Schema.DateTimeUtcFromString,
  removedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
});
export type PersonRecord = typeof PersonRecord.Type;

const ProjectShareRecord = Schema.Struct({
  projectId: ProjectId,
  personId: PersonId,
});

const InsertPersonInput = Schema.Struct({
  personId: PersonId,
  name: Schema.String,
  email: Schema.NullOr(Schema.String),
  createdAt: Schema.DateTimeUtcFromString,
});

const RenamePersonInput = Schema.Struct({ personId: PersonId, name: Schema.String });

const RemovePersonInput = Schema.Struct({
  personId: PersonId,
  removedAt: Schema.DateTimeUtcFromString,
});

const ShareInput = Schema.Struct({
  projectId: ProjectId,
  personId: PersonId,
  createdAt: Schema.DateTimeUtcFromString,
});

const UnshareInput = Schema.Struct({ projectId: ProjectId, personId: PersonId });

const ThreadOwnerRecord = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  createdByPersonId: Schema.NullOr(PersonId),
  /** The thread a subagent works for; null for every other thread. */
  subagentOf: Schema.NullOr(ThreadId),
});
export type ThreadOwnerRecord = typeof ThreadOwnerRecord.Type;

const ThreadTagRecord = Schema.Struct({ threadId: ThreadId, viewer: Schema.String });
const TagInput = Schema.Struct({
  threadId: ThreadId,
  viewer: Schema.String,
  createdAt: Schema.DateTimeUtcFromString,
});

/** The auth tables whose rows say which person a session or invite is for. */
const PERSON_COLUMN_TABLES = ["auth_sessions", "auth_pairing_links"] as const;

export class PeopleRepository extends Context.Service<
  PeopleRepository,
  {
    readonly listPeople: Effect.Effect<ReadonlyArray<PersonRecord>, PeopleRepositoryError>;
    readonly listShares: Effect.Effect<
      ReadonlyArray<typeof ProjectShareRecord.Type>,
      PeopleRepositoryError
    >;
    readonly insert: (
      input: typeof InsertPersonInput.Type,
    ) => Effect.Effect<void, PeopleRepositoryError>;
    /** False when the person is unknown or removed. */
    readonly rename: (
      input: typeof RenamePersonInput.Type,
    ) => Effect.Effect<boolean, PeopleRepositoryError>;
    /** Marks the person removed and drops their shares; false when unknown or already removed. */
    readonly remove: (
      input: typeof RemovePersonInput.Type,
    ) => Effect.Effect<boolean, PeopleRepositoryError>;
    /** False when the project is unknown or deleted. Sharing twice is not an error. */
    readonly share: (
      input: typeof ShareInput.Type,
    ) => Effect.Effect<boolean, PeopleRepositoryError>;
    readonly unshare: (
      input: typeof UnshareInput.Type,
    ) => Effect.Effect<void, PeopleRepositoryError>;
    /** The ones of these projects that still exist. */
    readonly liveProjectIds: (
      projectIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<ProjectId>, PeopleRepositoryError>;
    /** The project and creator of each of these threads that exists, deleted or not. */
    readonly threadOwners: (
      threadIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<ThreadOwnerRecord>, PeopleRepositoryError>;
    /** The threads this person started that are not deleted. */
    readonly threadsCreatedBy: (
      personId: PersonId,
    ) => Effect.Effect<ReadonlyArray<ThreadOwnerRecord>, PeopleRepositoryError>;
    /** Every thread that is not deleted and was not started by `personId` (null: the owner). */
    readonly threadsOfOthers: (
      personId: PersonId | null,
    ) => Effect.Effect<ReadonlyArray<ThreadOwnerRecord>, PeopleRepositoryError>;
    readonly listTags: Effect.Effect<
      ReadonlyArray<typeof ThreadTagRecord.Type>,
      PeopleRepositoryError
    >;
    /** Tagging twice is not an error. */
    readonly tag: (input: typeof TagInput.Type) => Effect.Effect<void, PeopleRepositoryError>;
    readonly untag: (
      input: typeof ThreadTagRecord.Type,
    ) => Effect.Effect<void, PeopleRepositoryError>;
    /** This server had people before teammates became part of Stoke Plus. */
    readonly freeTeammates: Effect.Effect<boolean, PeopleRepositoryError>;
    /**
     * Auth tables missing their `person_id` column. An upstream migration that rebuilds one would
     * drop it, and every member would then sign in as the owner.
     */
    readonly tablesMissingPersonColumn: Effect.Effect<ReadonlyArray<string>, PeopleRepositoryError>;
  }
>()("t3/persistence/People/PeopleRepository") {}

function toSqlOrDecodeError(operation: string) {
  return (cause: unknown): PeopleRepositoryError =>
    Schema.isSchemaError(cause)
      ? PersistenceDecodeError.fromSchemaError(`PeopleRepository.${operation}:decode`, cause)
      : new PersistenceSqlError({ operation: `PeopleRepository.${operation}:query`, cause });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const listPeopleRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: PersonRecord,
    execute: () => sql`
      SELECT
        person_id AS "personId",
        name AS "name",
        email AS "email",
        created_at AS "createdAt",
        removed_at AS "removedAt"
      FROM people
      ORDER BY created_at ASC, person_id ASC
    `,
  });

  const listShareRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectShareRecord,
    execute: () => sql`
      SELECT project_shares.project_id AS "projectId", project_shares.person_id AS "personId"
      FROM project_shares
      JOIN people ON people.person_id = project_shares.person_id
      WHERE people.removed_at IS NULL
      ORDER BY project_shares.created_at ASC, project_shares.project_id ASC
    `,
  });

  const insertRow = SqlSchema.void({
    Request: InsertPersonInput,
    execute: ({ personId, name, email, createdAt }) => sql`
      INSERT INTO people (person_id, name, email, role, created_at, removed_at)
      VALUES (${personId}, ${name}, ${email}, 'member', ${createdAt}, NULL)
    `,
  });

  const renameRows = SqlSchema.findAll({
    Request: RenamePersonInput,
    Result: Schema.Struct({ personId: PersonId }),
    execute: ({ personId, name }) => sql`
      UPDATE people SET name = ${name}
      WHERE person_id = ${personId} AND removed_at IS NULL
      RETURNING person_id AS "personId"
    `,
  });

  const removeRows = SqlSchema.findAll({
    Request: RemovePersonInput,
    Result: Schema.Struct({ personId: PersonId }),
    execute: ({ personId, removedAt }) => sql`
      UPDATE people SET removed_at = ${removedAt}
      WHERE person_id = ${personId} AND removed_at IS NULL
      RETURNING person_id AS "personId"
    `,
  });

  const deleteSharesOfPerson = SqlSchema.void({
    Request: Schema.Struct({ personId: PersonId }),
    execute: ({ personId }) => sql`DELETE FROM project_shares WHERE person_id = ${personId}`,
  });

  // Checked in the insert, so a project deleted meanwhile is not shared.
  const shareRows = SqlSchema.findAll({
    Request: ShareInput,
    Result: Schema.Struct({ live: Schema.Number }),
    execute: ({ projectId, personId, createdAt }) => sql`
      INSERT INTO project_shares (project_id, person_id, created_at)
      SELECT ${projectId}, ${personId}, ${createdAt}
      WHERE EXISTS (
        SELECT 1 FROM projection_projects
        WHERE project_id = ${projectId} AND deleted_at IS NULL
      )
      ON CONFLICT (project_id, person_id) DO NOTHING
      RETURNING 1 AS "live"
    `,
  });

  const projectIsLive = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: ProjectId }),
    Result: Schema.Struct({ live: Schema.Number }),
    execute: ({ projectId }) => sql`
      SELECT 1 AS "live" FROM projection_projects
      WHERE project_id = ${projectId} AND deleted_at IS NULL
    `,
  });

  const unshareRow = SqlSchema.void({
    Request: UnshareInput,
    execute: ({ projectId, personId }) => sql`
      DELETE FROM project_shares WHERE project_id = ${projectId} AND person_id = ${personId}
    `,
  });

  const deleteTagsOfPerson = SqlSchema.void({
    Request: Schema.Struct({ personId: PersonId }),
    execute: ({ personId }) => sql`DELETE FROM thread_person_tags WHERE viewer = ${personId}`,
  });

  const listTagRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ThreadTagRecord,
    execute: () => sql`SELECT thread_id AS "threadId", viewer AS "viewer" FROM thread_person_tags`,
  });

  const tagRow = SqlSchema.void({
    Request: TagInput,
    execute: ({ threadId, viewer, createdAt }) => sql`
      INSERT INTO thread_person_tags (thread_id, viewer, created_at)
      VALUES (${threadId}, ${viewer}, ${createdAt})
      ON CONFLICT (thread_id, viewer) DO NOTHING
    `,
  });

  const untagRow = SqlSchema.void({
    Request: ThreadTagRecord,
    execute: ({ threadId, viewer }) => sql`
      DELETE FROM thread_person_tags WHERE thread_id = ${threadId} AND viewer = ${viewer}
    `,
  });

  const liveProjectRows = SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: Schema.Struct({ projectId: ProjectId }),
    execute: (projectIds) => sql`
      SELECT project_id AS "projectId" FROM projection_projects
      WHERE deleted_at IS NULL AND project_id IN ${sql.in(projectIds)}
    `,
  });

  const ownerColumns = sql.literal(`
    thread_id AS "threadId",
    project_id AS "projectId",
    json_extract(payload_json, '$.createdByPersonId') AS "createdByPersonId",
    CASE WHEN json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
      THEN json_extract(payload_json, '$.lineage.parentThreadId') END AS "subagentOf"
  `);

  const threadOwnerRows = SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: ThreadOwnerRecord,
    execute: (threadIds) => sql`
      SELECT ${ownerColumns}
      FROM orchestration_v2_projection_threads
      WHERE thread_id IN ${sql.in(threadIds)}
    `,
  });

  const createdByRows = SqlSchema.findAll({
    Request: PersonId,
    Result: ThreadOwnerRecord,
    execute: (personId) => sql`
      SELECT ${ownerColumns}
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND json_extract(payload_json, '$.createdByPersonId') = ${personId}
    `,
  });

  const othersRows = SqlSchema.findAll({
    Request: Schema.NullOr(PersonId),
    Result: ThreadOwnerRecord,
    execute: (personId) => sql`
      SELECT ${ownerColumns}
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND json_extract(payload_json, '$.createdByPersonId') IS NOT ${personId}
    `,
  });

  const personColumnRows = SqlSchema.findAll({
    Request: Schema.Struct({ table: Schema.String }),
    Result: Schema.Struct({ name: Schema.String }),
    execute: ({ table }) =>
      sql`SELECT name FROM pragma_table_info(${table}) WHERE name = 'person_id'`,
  });

  const freeTeammateRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ since: Schema.String }),
    execute: () => sql`SELECT since FROM free_teammates`,
  });

  const insert: PeopleRepository["Service"]["insert"] = (input) =>
    insertRow(input).pipe(Effect.mapError(toSqlOrDecodeError("insert")));

  const rename: PeopleRepository["Service"]["rename"] = (input) =>
    renameRows(input).pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(toSqlOrDecodeError("rename")),
    );

  const remove: PeopleRepository["Service"]["remove"] = (input) =>
    sql
      .withTransaction(
        removeRows(input).pipe(
          Effect.tap((rows) =>
            rows.length > 0
              ? Effect.andThen(
                  deleteSharesOfPerson({ personId: input.personId }),
                  deleteTagsOfPerson({ personId: input.personId }),
                )
              : Effect.void,
          ),
        ),
      )
      .pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(toSqlOrDecodeError("remove")),
      );

  const share: PeopleRepository["Service"]["share"] = (input) =>
    shareRows(input).pipe(
      Effect.flatMap((rows) =>
        rows.length > 0
          ? Effect.succeed(true)
          : projectIsLive({ projectId: input.projectId }).pipe(
              Effect.map((live) => live.length > 0),
            ),
      ),
      Effect.mapError(toSqlOrDecodeError("share")),
    );

  const unshare: PeopleRepository["Service"]["unshare"] = (input) =>
    unshareRow(input).pipe(Effect.mapError(toSqlOrDecodeError("unshare")));

  return PeopleRepository.of({
    listPeople: listPeopleRows(undefined).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toSqlOrDecodeError("listPeople")),
    ),
    listShares: listShareRows(undefined).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toSqlOrDecodeError("listShares")),
    ),
    insert,
    rename,
    remove,
    share,
    unshare,
    liveProjectIds: Effect.fn("PeopleRepository.liveProjectIds")(function* (projectIds) {
      if (projectIds.length === 0) return [];
      const rows = yield* liveProjectRows(projectIds).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(toSqlOrDecodeError("liveProjectIds")),
      );
      return rows.map((row) => row.projectId);
    }),
    threadOwners: Effect.fn("PeopleRepository.threadOwners")(function* (threadIds) {
      if (threadIds.length === 0) return [];
      return yield* threadOwnerRows(threadIds).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(toSqlOrDecodeError("threadOwners")),
      );
    }),
    threadsCreatedBy: Effect.fn("PeopleRepository.threadsCreatedBy")(function* (personId) {
      return yield* createdByRows(personId).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(toSqlOrDecodeError("threadsCreatedBy")),
      );
    }),
    threadsOfOthers: Effect.fn("PeopleRepository.threadsOfOthers")(function* (personId) {
      return yield* othersRows(personId).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(toSqlOrDecodeError("threadsOfOthers")),
      );
    }),
    freeTeammates: freeTeammateRows(undefined).pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(toSqlOrDecodeError("freeTeammates")),
    ),
    listTags: listTagRows(undefined).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toSqlOrDecodeError("listTags")),
    ),
    tag: Effect.fn("PeopleRepository.tag")(function* (input) {
      return yield* tagRow(input).pipe(Effect.mapError(toSqlOrDecodeError("tag")));
    }),
    untag: Effect.fn("PeopleRepository.untag")(function* (input) {
      return yield* untagRow(input).pipe(Effect.mapError(toSqlOrDecodeError("untag")));
    }),
    tablesMissingPersonColumn: Effect.forEach(PERSON_COLUMN_TABLES, (table) =>
      personColumnRows({ table }).pipe(Effect.map((rows) => (rows.length > 0 ? [] : [table]))),
    ).pipe(
      Effect.map((missing) => missing.flat()),
      NodeSqliteClient.readOnly,
      Effect.mapError(toSqlOrDecodeError("tablesMissingPersonColumn")),
    ),
  });
});

export const layer = Layer.effect(PeopleRepository, make);
