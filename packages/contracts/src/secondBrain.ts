import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";

const NoteId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));
const ProjectInput = Schema.Struct({ projectId: ProjectId });

export const SecondBrainNote = Schema.Struct({
  noteId: Schema.String,
  title: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type SecondBrainNote = typeof SecondBrainNote.Type;

export const SecondBrainNodeKind = Schema.Literals(["project", "note", "chat", "file", "tag"]);
export type SecondBrainNodeKind = typeof SecondBrainNodeKind.Type;

export const SecondBrainGraphNode = Schema.Struct({
  id: Schema.String,
  kind: SecondBrainNodeKind,
  label: Schema.String,
  /** Note id, thread id, saved file name, tag, or project id. */
  ref: Schema.String,
  /** A linked note that does not exist yet, a deleted chat, or a file that was never saved. */
  missing: Schema.Boolean,
  /** Saved entries for a chat, saved copies for a file, notes for a tag. */
  count: Schema.Number,
  updatedAt: Schema.NullOr(Schema.String),
});
export type SecondBrainGraphNode = typeof SecondBrainGraphNode.Type;

export const SecondBrainGraphEdge = Schema.Struct({
  source: Schema.String,
  target: Schema.String,
  /** link: a note's [[link]]; tag: a note's #tag; chat: project to chat; file: chat to saved file. */
  kind: Schema.Literals(["link", "tag", "chat", "file"]),
});
export type SecondBrainGraphEdge = typeof SecondBrainGraphEdge.Type;

export const SecondBrainGraph = Schema.Struct({
  enabled: Schema.Boolean,
  truncated: Schema.Boolean,
  nodes: Schema.Array(SecondBrainGraphNode),
  edges: Schema.Array(SecondBrainGraphEdge),
});
export type SecondBrainGraph = typeof SecondBrainGraph.Type;

export const SecondBrainGraphInput = ProjectInput;
export const SecondBrainClearInput = ProjectInput;
export const SecondBrainNoteInput = Schema.Struct({ projectId: ProjectId, noteId: NoteId });
export const SecondBrainSaveNoteInput = Schema.Struct({
  projectId: ProjectId,
  /** Null creates a note. */
  noteId: Schema.NullOr(NoteId),
  title: Schema.String.check(Schema.isMaxLength(1_000)),
  body: Schema.String.check(Schema.isMaxLength(200_000)),
  /**
   * The `updatedAt` of the note the edit started from. When given, the save is refused with
   * `conflict` if the note changed since, so two editors never silently overwrite each other.
   * Left out, the save overwrites whatever is stored.
   */
  baseUpdatedAt: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
});
export const SecondBrainDeleteEntryInput = Schema.Struct({
  projectId: ProjectId,
  kind: Schema.String.check(Schema.isMaxLength(32)),
  sourceId: Schema.String.check(Schema.isMaxLength(256)),
});

export const SecondBrainSearchInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(512)),
  /** Null searches every project with Second Brain turned on. */
  projectId: Schema.NullOr(ProjectId),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
});
export const SecondBrainSearchHit = Schema.Struct({
  projectId: ProjectId,
  kind: Schema.Literals(["note", "entry"]),
  noteId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  sourceId: Schema.NullOr(Schema.String),
  entryKind: Schema.NullOr(Schema.String),
  /** The note title, or the chat title for a saved entry. */
  title: Schema.String,
  excerpt: Schema.String,
  recordedAt: Schema.String,
});
export type SecondBrainSearchHit = typeof SecondBrainSearchHit.Type;
export const SecondBrainSearchResult = Schema.Struct({
  hits: Schema.Array(SecondBrainSearchHit),
  hasMore: Schema.Boolean,
});

export const SecondBrainErrorReason = Schema.Literals([
  "disabled",
  "not-found",
  "invalid-title",
  "title-taken",
  "unavailable",
  "conflict",
]);
export type SecondBrainErrorReason = typeof SecondBrainErrorReason.Type;

export class SecondBrainError extends Schema.TaggedError<SecondBrainError>()("SecondBrainError", {
  reason: SecondBrainErrorReason,
  /** With `conflict`: the note as it is stored now, to reload it or to save over it. */
  current: Schema.optional(SecondBrainNote),
}) {
  override get message(): string {
    return `Second Brain request failed: ${this.reason}.`;
  }
}
