import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import {
  SecondBrainError,
  type BrainPage,
  type BrainPageInput,
  type ProjectId,
  type SecondBrainDeleteEntryInput,
  type SecondBrainGraph,
  type SecondBrainGraphEdge,
  type SecondBrainGraphNode,
  type SecondBrainNote,
  type SecondBrainSaveNoteInput,
  type SecondBrainSearchHit,
  type SecondBrainSearchInput,
  type SecondBrainSearchResult,
} from "@t3tools/contracts";
import {
  normalizeSecondBrainTitle,
  renameSecondBrainNoteLinks,
  secondBrainKey,
  secondBrainLinks,
  secondBrainTitleProblem,
} from "@t3tools/shared/secondBrainLinks";
import * as ServerConfig from "../config.ts";
import {
  brainFileKeyDirectory,
  brainFilePath,
  brainProjectDirectory,
  captureBrainFiles,
  newNoteId,
  type BrainEntry,
} from "./secondBrainFiles.ts";

class BrainFileError extends Schema.TaggedError<BrainFileError>()("BrainFileError", {
  cause: Schema.Defect(),
}) {}

export class SecondBrainStorageError extends Schema.TaggedError<SecondBrainStorageError>()(
  "SecondBrainStorageError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Second Brain could not read or write its saved data.";
  }
}

const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const removeFileKeys = Effect.fn("SecondBrain.removeFileKeys")(function* (
  projectId: string,
  fileKeys: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  for (const fileKey of new Set(fileKeys)) {
    const directory = brainFileKeyDirectory(config.stateDir, projectId, fileKey);
    if (directory) yield* fs.remove(directory, { recursive: true, force: true });
  }
});

const captureEntry = Effect.fn("SecondBrain.captureEntry")(function* (
  entry: BrainEntry,
  attachmentIds?: ReadonlySet<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const known =
    entry.kind === "checkpoint"
      ? yield* sql<{
          name: string;
        }>`SELECT DISTINCT name FROM second_brain_copies WHERE project_id=${entry.project_id} AND kind='checkpoint'`
      : [];
  const result = yield* Effect.tryPromise({
    try: (signal) =>
      captureBrainFiles(
        entry,
        config,
        new Set(known.map((row) => row.name)),
        signal,
        attachmentIds,
      ),
    catch: (cause) => new BrainFileError({ cause }),
  });
  const kept = yield* sql.withTransaction(
    Effect.gen(function* () {
      const [entryRow] =
        yield* sql`SELECT 1 FROM second_brain_entries WHERE project_id=${entry.project_id} AND kind=${entry.kind} AND source_id=${entry.source_id}`;
      if (!entryRow) return false;
      for (const copy of result.copies) {
        yield* sql`INSERT OR IGNORE INTO second_brain_copies(project_id,kind,source_id,name,file_key)
        VALUES(${entry.project_id},${entry.kind},${entry.source_id},${copy.name},${copy.fileKey})`;
      }
      if (!attachmentIds && !result.pending) {
        yield* sql`UPDATE second_brain_entries SET next_attempt=NULL WHERE project_id=${entry.project_id} AND kind=${entry.kind} AND source_id=${entry.source_id} AND files_json=${entry.files_json}`;
      }
      return true;
    }),
  );
  // The entry was deleted or cleared while its files were copying.
  if (!kept)
    return yield* removeFileKeys(
      entry.project_id,
      result.copies.map((copy) => copy.fileKey),
    ).pipe(Effect.mapError((cause) => new BrainFileError({ cause })));
  if (result.pending) return yield* new BrainFileError({ cause: "Source file copy incomplete" });
});

export const capturePending = Effect.fn("SecondBrain.capturePending")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<BrainEntry>`SELECT e.* FROM second_brain_entries e
    JOIN projection_projects p USING(project_id) WHERE e.next_attempt <= unixepoch()
    AND p.second_brain_enabled=1 AND p.deleted_at IS NULL
    ORDER BY e.next_attempt,e.recorded_at LIMIT 24`;
  for (const entry of rows) {
    yield* captureEntry(entry).pipe(
      Effect.catchTags({
        BrainFileError: () =>
          sql`UPDATE second_brain_entries SET next_attempt=unixepoch()+60 WHERE project_id=${entry.project_id} AND kind=${entry.kind} AND source_id=${entry.source_id} AND next_attempt IS NOT NULL`,
      }),
    );
  }
  return rows.length;
});

/** Removes the copied files of projects whose rows a deletion trigger already removed. */
export const processPurges = Effect.fn("SecondBrain.processPurges")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const rows = yield* sql<{
    projectId: string;
  }>`SELECT project_id AS projectId FROM second_brain_purges`;
  for (const { projectId } of rows) {
    yield* fs.remove(brainProjectDirectory(config.stateDir, projectId), {
      recursive: true,
      force: true,
    });
    yield* sql`DELETE FROM second_brain_purges WHERE project_id=${projectId}`;
  }
});

// A user may delete a thread or roll back a turn before the background worker runs.
export class PreserveSources extends Context.Reference<{
  beforeRemoval: (
    kind: "attachment" | "checkpoint",
    ids: readonly string[],
  ) => Effect.Effect<void, BrainFileError>;
}>("putman/SecondBrain/PreserveSources", {
  defaultValue: () => ({ beforeRemoval: () => Effect.void }),
}) {}

export const preservation = Layer.effect(
  PreserveSources,
  Effect.gen(function* () {
    const services = yield* Effect.context<
      SqlClient.SqlClient | ServerConfig.ServerConfig | FileSystem.FileSystem
    >();
    const sql = yield* SqlClient.SqlClient;
    return {
      beforeRemoval: Effect.fn("SecondBrain.beforeRemoval")(
        function* (kind: "attachment" | "checkpoint", ids: readonly string[]) {
          if (!ids.length) return;
          const requested = yield* encodeIds(ids);
          const rows =
            kind === "attachment"
              ? yield* sql<BrainEntry>`SELECT e.* FROM second_brain_entries e WHERE next_attempt IS NOT NULL AND kind IN ('user','assistant')
        AND EXISTS (SELECT 1 FROM json_each(e.files_json) j WHERE json_extract(j.value,'$.id') IN (SELECT value FROM json_each(${requested}))) ORDER BY recorded_at`
              : yield* sql<BrainEntry>`SELECT e.* FROM second_brain_entries e WHERE next_attempt IS NOT NULL AND kind='checkpoint'
        AND (checkpoint_ref IN (SELECT value FROM json_each(${requested})) OR parent_ref IN (SELECT value FROM json_each(${requested}))) ORDER BY recorded_at`;
          const attachments = kind === "attachment" ? new Set(ids) : undefined;
          // Best effort: an unreadable source must not block the rollback or cleanup that asked.
          for (const entry of rows)
            yield* captureEntry(entry, attachments).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Second Brain could not preserve a source before removal", {
                  kind,
                  sourceId: entry.source_id,
                  cause,
                }),
              ),
            );
        },
        Effect.provide(services),
        Effect.mapError((cause) => new BrainFileError({ cause })),
      ),
    };
  }),
);
export const start = Effect.gen(function* () {
  const cycle = processPurges().pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Second Brain could not remove a deleted project's files", { cause }),
    ),
    Effect.andThen(capturePending()),
    Effect.catch((cause) =>
      Effect.logWarning("Second Brain file worker could not read its queue", { cause }).pipe(
        Effect.as(0),
      ),
    ),
    Effect.flatMap((count) => (count === 24 ? Effect.yieldNow : Effect.sleep("10 seconds"))),
  );
  yield* Effect.forkScoped(Effect.forever(cycle));
});

export const RecallResult = Schema.Struct({
  enabled: Schema.Boolean,
  entries: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      sourceId: Schema.String,
      kind: Schema.String,
      recordedAt: Schema.String,
      excerpt: Schema.String,
      filesPending: Schema.Boolean,
      copies: Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String })),
    }),
  ),
});
export const recall = Effect.fn("SecondBrain.recall")(function* (
  projectId: ProjectId,
  query: string,
  offset = 0,
  limit = 15,
  threadId: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const [project] =
    yield* sql`SELECT 1 FROM projection_projects WHERE project_id=${projectId} AND second_brain_enabled=1 AND deleted_at IS NULL`;
  if (!project) return { enabled: false, entries: [] };
  const needle = query.trim();
  const rows = yield* sql<{
    sourceId: string;
    threadId: string;
    kind: string;
    recordedAt: string;
    excerpt: string;
    filesPending: number;
  }>`
    SELECT e.source_id AS sourceId,e.thread_id AS threadId,e.kind,e.recorded_at AS recordedAt,
      substr(CASE WHEN e.kind='checkpoint' THEN coalesce((SELECT group_concat(json_extract(j.value,'$.path'),char(10)) FROM json_each(e.files_json) j),'') ELSE e.body END,
        max(1,instr(lower(e.body),lower(${needle}))-180),1800) AS excerpt,
      (e.next_attempt IS NOT NULL) AS filesPending FROM second_brain_entries e
    JOIN projection_projects p USING(project_id)
    WHERE e.project_id=${projectId} AND p.second_brain_enabled=1 AND p.deleted_at IS NULL
      AND (${threadId} IS NULL OR e.thread_id=${threadId})
      AND (instr(lower(e.body),lower(${needle}))>0 OR instr(lower(e.files_json),lower(${needle}))>0)
    ORDER BY e.recorded_at DESC,e.source_id,e.kind LIMIT ${limit} OFFSET ${offset}`;
  const entries = yield* Effect.forEach(rows, (row) =>
    Effect.gen(function* () {
      const files = yield* sql<{
        name: string;
        file_key: string;
      }>`SELECT name,file_key FROM second_brain_copies
      WHERE project_id=${projectId} AND kind=${row.kind} AND source_id=${row.sourceId} ORDER BY name`;
      return {
        ...row,
        filesPending: row.filesPending === 1,
        copies: files.map((file) => ({
          name: file.name,
          path: brainFilePath(config.stateDir, projectId, file.file_key, file.name),
        })),
      };
    }),
  );
  return { enabled: true, entries };
});

type Failure = SecondBrainError | SecondBrainStorageError;

export class SecondBrain extends Context.Service<
  SecondBrain,
  {
    readonly browse: (
      input: typeof BrainPageInput.Type,
    ) => Effect.Effect<typeof BrainPage.Type, SecondBrainStorageError>;
    /** Notes, chats with saved entries, saved files and tags, with the links between them. */
    readonly graph: (projectId: ProjectId) => Effect.Effect<SecondBrainGraph, Failure>;
    readonly note: (input: {
      readonly projectId: ProjectId;
      readonly noteId: string;
    }) => Effect.Effect<SecondBrainNote, Failure>;
    /** Renaming a note also points every `[[old title]]` link in the project at the new title. */
    readonly saveNote: (
      input: typeof SecondBrainSaveNoteInput.Type,
    ) => Effect.Effect<SecondBrainNote, Failure>;
    readonly deleteNote: (input: {
      readonly projectId: ProjectId;
      readonly noteId: string;
    }) => Effect.Effect<void, Failure>;
    readonly deleteEntry: (
      input: typeof SecondBrainDeleteEntryInput.Type,
    ) => Effect.Effect<void, Failure>;
    /** Removes every saved entry, copied file, note and link of the project. */
    readonly clear: (projectId: ProjectId) => Effect.Effect<void, Failure>;
    /** Searches notes and saved entries across every project with Second Brain turned on. */
    readonly search: (
      input: typeof SecondBrainSearchInput.Type,
    ) => Effect.Effect<typeof SecondBrainSearchResult.Type, Failure>;
  }
>()("t3/project/SecondBrain") {}

const isSecondBrainError = Schema.is(SecondBrainError);
const storageFailure = (cause: unknown): Failure =>
  isSecondBrainError(cause) ? cause : new SecondBrainStorageError({ cause });

/**
 * A note's next `updatedAt`: now, or just after the stored time when the clock has not moved past
 * it, so every save reads as a new version to an editor's stale-write check.
 */
function nextNoteVersion(stored: string, now: DateTime.Utc): string {
  const previous = DateTime.make(stored);
  return Option.isSome(previous) &&
    DateTime.toEpochMillis(previous.value) >= DateTime.toEpochMillis(now)
    ? DateTime.formatIso(DateTime.add(previous.value, { milliseconds: 1 }))
    : DateTime.formatIso(now);
}

const NOTE_LIMIT = 2_000;
const CHAT_LIMIT = 300;
const FILE_LIMIT = 600;

interface GraphRows {
  readonly project: { readonly id: string; readonly title: string };
  readonly notes: readonly { noteId: string; title: string; titleKey: string; updatedAt: string }[];
  readonly links: readonly { noteId: string; kind: string; target: string; label: string }[];
  readonly chats: readonly {
    threadId: string;
    title: string | null;
    deletedAt: string | null;
    count: number;
    updatedAt: string | null;
  }[];
  readonly files: readonly { name: string; threadId: string; count: number; updatedAt: string }[];
}

function buildGraph(rows: GraphRows, truncated: boolean): SecondBrainGraph {
  const nodes = new Map<string, SecondBrainGraphNode>();
  const edges = new Map<string, SecondBrainGraphEdge>();
  const node = (
    value: Omit<SecondBrainGraphNode, "count" | "updatedAt"> & Partial<SecondBrainGraphNode>,
  ) => {
    const existing = nodes.get(value.id);
    if (existing) return existing;
    const created = { count: 0, updatedAt: null, ...value };
    nodes.set(value.id, created);
    return created;
  };
  const edge = (source: string, target: string, kind: SecondBrainGraphEdge["kind"]) => {
    if (source !== target) edges.set(`${kind}\0${source}\0${target}`, { source, target, kind });
  };
  node({
    id: "project",
    kind: "project",
    label: rows.project.title,
    ref: rows.project.id,
    missing: false,
  });
  const noteByKey = new Map<string, string>();
  for (const note of rows.notes) {
    const id = `note:${note.noteId}`;
    node({
      id,
      kind: "note",
      label: note.title,
      ref: note.noteId,
      missing: false,
      updatedAt: note.updatedAt,
    });
    noteByKey.set(note.titleKey, id);
  }
  for (const chat of rows.chats) {
    const id = `chat:${chat.threadId}`;
    node({
      id,
      kind: "chat",
      label: chat.title ?? "",
      ref: chat.threadId,
      missing: chat.title === null || chat.deletedAt !== null,
      count: chat.count,
      updatedAt: chat.updatedAt,
    });
    if (chat.count > 0) edge("project", id, "chat");
  }
  for (const file of rows.files) {
    const chat = nodes.get(`chat:${file.threadId}`);
    if (!chat) continue;
    const saved = node({
      id: `file:${file.name}`,
      kind: "file",
      label: file.name,
      ref: file.name,
      missing: false,
    });
    nodes.set(saved.id, {
      ...saved,
      count: saved.count + file.count,
      updatedAt:
        saved.updatedAt && saved.updatedAt > file.updatedAt ? saved.updatedAt : file.updatedAt,
    });
    edge(chat.id, saved.id, "file");
  }
  for (const link of rows.links) {
    const source = `note:${link.noteId}`;
    if (!nodes.has(source)) continue;
    if (link.kind === "note") {
      const target =
        noteByKey.get(link.target) ??
        node({
          id: `ghost:${link.target}`,
          kind: "note",
          label: link.label,
          ref: link.label,
          missing: true,
        }).id;
      edge(source, target, "link");
    } else if (link.kind === "tag") {
      const tag = node({
        id: `tag:${link.target}`,
        kind: "tag",
        label: link.label,
        ref: link.target,
        missing: false,
      });
      nodes.set(tag.id, { ...tag, count: tag.count + 1 });
      edge(source, tag.id, "tag");
    } else if (link.kind === "chat" || link.kind === "file") {
      const target = node({
        id: `${link.kind}:${link.target}`,
        kind: link.kind,
        label: link.kind === "file" ? link.target : "",
        ref: link.target,
        missing: true,
      });
      edge(source, target.id, "link");
    }
  }
  return { enabled: true, truncated, nodes: [...nodes.values()], edges: [...edges.values()] };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const services = yield* Effect.context<
    SqlClient.SqlClient | ServerConfig.ServerConfig | FileSystem.FileSystem
  >();

  const activeProject = (projectId: string) =>
    sql<{
      title: string;
      enabled: number;
    }>`SELECT title, second_brain_enabled AS enabled FROM projection_projects WHERE project_id=${projectId} AND deleted_at IS NULL`.pipe(
      Effect.map((rows) => rows[0]),
    );
  const requireEnabled = (projectId: string) =>
    activeProject(projectId).pipe(
      Effect.filterOrFail(
        (project) => project?.enabled === 1,
        () => new SecondBrainError({ reason: "disabled" }),
      ),
    );
  const requireProject = (projectId: string) =>
    activeProject(projectId).pipe(
      Effect.filterOrFail(
        (project) => project !== undefined,
        () => new SecondBrainError({ reason: "not-found" }),
      ),
    );

  const writeLinks = Effect.fn("SecondBrain.writeLinks")(function* (
    projectId: string,
    noteId: string,
    body: string,
  ) {
    yield* sql`DELETE FROM second_brain_links WHERE project_id=${projectId} AND note_id=${noteId}`;
    for (const link of secondBrainLinks(body)) {
      const target =
        link.kind === "note" || link.kind === "tag" ? secondBrainKey(link.target) : link.target;
      yield* sql`INSERT OR IGNORE INTO second_brain_links(project_id,note_id,kind,target,label)
        VALUES(${projectId},${noteId},${link.kind},${target},${link.target})`;
    }
  });

  const browse: SecondBrain["Service"]["browse"] = Effect.fn("SecondBrain.browse")(
    function* ({ projectId, query, offset, threadId }) {
      const { enabled, entries } = yield* recall(projectId, query, offset, 16, threadId ?? null);
      return {
        enabled,
        hasMore: entries.length > 15,
        entries: entries.slice(0, 15).map(({ copies, ...entry }) => ({
          ...entry,
          files: copies.map((copy) => copy.name),
        })),
      };
    },
    Effect.provide(services),
    Effect.mapError((cause) => new SecondBrainStorageError({ cause })),
  );

  const graph: SecondBrain["Service"]["graph"] = Effect.fn("SecondBrain.graph")(function* (
    projectId,
  ) {
    const project = yield* activeProject(projectId);
    if (project?.enabled !== 1) return { enabled: false, truncated: false, nodes: [], edges: [] };
    const notes = yield* sql<GraphRows["notes"][number]>`
        SELECT note_id AS noteId, title, title_key AS titleKey, updated_at AS updatedAt
        FROM second_brain_notes WHERE project_id=${projectId} ORDER BY updated_at DESC LIMIT ${NOTE_LIMIT + 1}`;
    const links = yield* sql<GraphRows["links"][number]>`
        SELECT note_id AS noteId, kind, target, label FROM second_brain_links WHERE project_id=${projectId}`;
    const savedChats = yield* sql<GraphRows["chats"][number]>`
        SELECT e.thread_id AS threadId, t.title, t.deleted_at AS deletedAt, count(*) AS count, max(e.recorded_at) AS updatedAt
        FROM second_brain_entries e LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=e.thread_id
        WHERE e.project_id=${projectId} GROUP BY e.thread_id ORDER BY updatedAt DESC LIMIT ${CHAT_LIMIT + 1}`;
    const linkedChats = yield* sql<GraphRows["chats"][number]>`
        SELECT thread_id AS threadId, title, deleted_at AS deletedAt, 0 AS count, NULL AS updatedAt
        FROM orchestration_v2_projection_threads WHERE project_id=${projectId}
          AND thread_id IN (SELECT target FROM second_brain_links WHERE project_id=${projectId} AND kind='chat')`;
    const files = yield* sql<GraphRows["files"][number]>`
        SELECT c.name, e.thread_id AS threadId, count(*) AS count, max(e.recorded_at) AS updatedAt
        FROM second_brain_copies c JOIN second_brain_entries e
          ON e.project_id=c.project_id AND e.kind=c.kind AND e.source_id=c.source_id
        WHERE c.project_id=${projectId} GROUP BY c.name, e.thread_id ORDER BY updatedAt DESC LIMIT ${FILE_LIMIT + 1}`;
    return buildGraph(
      {
        project: { id: projectId, title: project.title },
        notes: notes.slice(0, NOTE_LIMIT),
        links,
        chats: [...savedChats.slice(0, CHAT_LIMIT), ...linkedChats],
        files: files.slice(0, FILE_LIMIT),
      },
      notes.length > NOTE_LIMIT || savedChats.length > CHAT_LIMIT || files.length > FILE_LIMIT,
    );
  }, Effect.mapError(storageFailure));

  const note: SecondBrain["Service"]["note"] = Effect.fn("SecondBrain.note")(function* ({
    projectId,
    noteId,
  }) {
    yield* requireEnabled(projectId);
    const [row] = yield* sql<SecondBrainNote>`
        SELECT note_id AS noteId, title, body, created_at AS createdAt, updated_at AS updatedAt
        FROM second_brain_notes WHERE project_id=${projectId} AND note_id=${noteId}`;
    if (!row) return yield* new SecondBrainError({ reason: "not-found" });
    return row;
  }, Effect.mapError(storageFailure));

  const saveNote: SecondBrain["Service"]["saveNote"] = Effect.fn("SecondBrain.saveNote")(function* (
    input,
  ) {
    yield* requireEnabled(input.projectId);
    if (secondBrainTitleProblem(input.title) !== null)
      return yield* new SecondBrainError({ reason: "invalid-title" });
    const title = normalizeSecondBrainTitle(input.title);
    const key = secondBrainKey(title);
    const nowAt = yield* DateTime.now;
    const now = DateTime.formatIso(nowAt);
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const [existing] =
          input.noteId === null
            ? []
            : yield* sql<SecondBrainNote & { titleKey: string }>`
                SELECT note_id AS noteId, title, title_key AS titleKey, body,
                  created_at AS createdAt, updated_at AS updatedAt FROM second_brain_notes
                WHERE project_id=${input.projectId} AND note_id=${input.noteId}`;
        if (input.noteId !== null && !existing)
          return yield* new SecondBrainError({ reason: "not-found" });
        // Another window, device or agent saved since this edit began: hand back what is stored.
        if (
          existing &&
          input.baseUpdatedAt !== undefined &&
          existing.updatedAt !== input.baseUpdatedAt
        ) {
          const { titleKey: _titleKey, ...current } = existing;
          return yield* new SecondBrainError({ reason: "conflict", current });
        }
        const updatedAt = existing ? nextNoteVersion(existing.updatedAt, nowAt) : now;
        const noteId = input.noteId ?? newNoteId();
        const [taken] = yield* sql`SELECT 1 FROM second_brain_notes
            WHERE project_id=${input.projectId} AND title_key=${key} AND note_id<>${noteId}`;
        if (taken) return yield* new SecondBrainError({ reason: "title-taken" });
        let body = input.body;
        if (existing && existing.titleKey !== key) {
          body = renameSecondBrainNoteLinks(body, existing.titleKey, title);
          const linking = yield* sql<{ noteId: string; body: string; updatedAt: string }>`
              SELECT note_id AS noteId, body, updated_at AS updatedAt FROM second_brain_notes
              WHERE project_id=${input.projectId} AND note_id<>${noteId} AND note_id IN (
                SELECT note_id FROM second_brain_links
                WHERE project_id=${input.projectId} AND kind='note' AND target=${existing.titleKey})`;
          for (const other of linking) {
            const renamed = renameSecondBrainNoteLinks(other.body, existing.titleKey, title);
            yield* sql`UPDATE second_brain_notes
                SET body=${renamed}, updated_at=${nextNoteVersion(other.updatedAt, nowAt)}
                WHERE project_id=${input.projectId} AND note_id=${other.noteId}`;
            yield* writeLinks(input.projectId, other.noteId, renamed);
          }
        }
        const createdAt = existing?.createdAt ?? now;
        yield* sql`INSERT INTO second_brain_notes(project_id,note_id,title,title_key,body,created_at,updated_at)
            VALUES(${input.projectId},${noteId},${title},${key},${body},${createdAt},${updatedAt})
            ON CONFLICT(project_id,note_id) DO UPDATE SET title=excluded.title, title_key=excluded.title_key,
              body=excluded.body, updated_at=excluded.updated_at`;
        yield* writeLinks(input.projectId, noteId, body);
        return { noteId, title, body, createdAt, updatedAt };
      }),
    );
  }, Effect.mapError(storageFailure));

  const deleteNote: SecondBrain["Service"]["deleteNote"] = Effect.fn("SecondBrain.deleteNote")(
    function* ({ projectId, noteId }) {
      yield* requireProject(projectId);
      yield* sql.withTransaction(
        Effect.all([
          sql`DELETE FROM second_brain_notes WHERE project_id=${projectId} AND note_id=${noteId}`,
          sql`DELETE FROM second_brain_links WHERE project_id=${projectId} AND note_id=${noteId}`,
        ]),
      );
    },
    Effect.mapError(storageFailure),
  );

  const deleteEntry: SecondBrain["Service"]["deleteEntry"] = Effect.fn("SecondBrain.deleteEntry")(
    function* ({ projectId, kind, sourceId }) {
      yield* requireProject(projectId);
      const copies = yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{
            fileKey: string;
          }>`SELECT file_key AS fileKey FROM second_brain_copies
            WHERE project_id=${projectId} AND kind=${kind} AND source_id=${sourceId}`;
          yield* sql`DELETE FROM second_brain_copies WHERE project_id=${projectId} AND kind=${kind} AND source_id=${sourceId}`;
          yield* sql`DELETE FROM second_brain_entries WHERE project_id=${projectId} AND kind=${kind} AND source_id=${sourceId}`;
          return rows;
        }),
      );
      yield* removeFileKeys(
        projectId,
        copies.map((copy) => copy.fileKey),
      );
    },
    Effect.provide(services),
    Effect.mapError(storageFailure),
  );

  const clear: SecondBrain["Service"]["clear"] = Effect.fn("SecondBrain.clear")(
    function* (projectId) {
      yield* requireProject(projectId);
      // Only the removed copies' folders: new captures may already be writing beside them.
      const copies = yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{
            fileKey: string;
          }>`SELECT file_key AS fileKey FROM second_brain_copies WHERE project_id=${projectId}`;
          for (const table of ["entries", "copies", "notes", "links"])
            yield* sql`DELETE FROM ${sql(`second_brain_${table}`)} WHERE project_id=${projectId}`;
          return rows;
        }),
      );
      yield* removeFileKeys(
        projectId,
        copies.map((copy) => copy.fileKey),
      );
    },
    Effect.provide(services),
    Effect.mapError(storageFailure),
  );

  const search: SecondBrain["Service"]["search"] = Effect.fn("SecondBrain.search")(function* ({
    query,
    projectId,
    limit,
  }) {
    const needle = query.trim();
    const hits = yield* sql<SecondBrainSearchHit>`SELECT * FROM (
        SELECT n.project_id AS projectId, 'note' AS kind, n.note_id AS noteId, NULL AS threadId,
          NULL AS sourceId, NULL AS entryKind, n.title,
          substr(n.body, max(1, instr(lower(n.body), lower(${needle})) - 120), 360) AS excerpt,
          n.updated_at AS recordedAt
        FROM second_brain_notes n JOIN projection_projects p ON p.project_id=n.project_id
        WHERE p.second_brain_enabled=1 AND p.deleted_at IS NULL
          AND (${projectId} IS NULL OR n.project_id=${projectId})
          AND (instr(lower(n.title), lower(${needle}))>0 OR instr(lower(n.body), lower(${needle}))>0)
        UNION ALL
        SELECT e.project_id, 'entry', NULL, e.thread_id, e.source_id, e.kind, coalesce(t.title, ''),
          substr(CASE WHEN e.kind='checkpoint' THEN coalesce((SELECT group_concat(json_extract(j.value,'$.path'),char(10)) FROM json_each(e.files_json) j),'') ELSE e.body END,
            max(1, instr(lower(e.body), lower(${needle})) - 120), 360),
          e.recorded_at
        FROM second_brain_entries e JOIN projection_projects p ON p.project_id=e.project_id
          LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=e.thread_id
        WHERE p.second_brain_enabled=1 AND p.deleted_at IS NULL
          AND (${projectId} IS NULL OR e.project_id=${projectId})
          AND (instr(lower(e.body), lower(${needle}))>0 OR instr(lower(e.files_json), lower(${needle}))>0)
      ) ORDER BY recordedAt DESC LIMIT ${limit + 1}`;
    return { hits: hits.slice(0, limit), hasMore: hits.length > limit };
  }, Effect.mapError(storageFailure));

  return SecondBrain.of({
    browse,
    graph,
    note,
    saveNote,
    deleteNote,
    deleteEntry,
    clear,
    search,
  });
});

export const layer = Layer.effect(SecondBrain, make);
