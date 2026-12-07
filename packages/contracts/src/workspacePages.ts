import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";

export const BrainPageInput = Schema.Struct({
  projectId: ProjectId,
  query: Schema.String.check(Schema.isMaxLength(512)),
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** Limits the page to one chat's saved entries. */
  threadId: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
});
export const BrainPage = Schema.Struct({
  enabled: Schema.Boolean,
  hasMore: Schema.Boolean,
  entries: Schema.Array(
    Schema.Struct({
      sourceId: Schema.String,
      threadId: Schema.String,
      kind: Schema.String,
      recordedAt: Schema.String,
      excerpt: Schema.String,
      filesPending: Schema.Boolean,
      files: Schema.Array(Schema.String),
    }),
  ),
});
export class WorkspacePageError extends Schema.TaggedError<WorkspacePageError>()(
  "WorkspacePageError",
  {
    message: Schema.String,
  },
) {}
