import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

/** A project-relative path that two or more active chats changed. */
export const FileOverlap = Schema.Struct({
  path: Schema.String,
  threads: Schema.Array(Schema.Struct({ id: ThreadId, title: Schema.String })),
});
export type FileOverlap = typeof FileOverlap.Type;

export const ProjectFileOverlapsInput = Schema.Struct({ projectId: ProjectId });
export type ProjectFileOverlapsInput = typeof ProjectFileOverlapsInput.Type;

export class ProjectFileOverlapsError extends Schema.TaggedError<ProjectFileOverlapsError>()(
  "ProjectFileOverlapsError",
  { message: Schema.String },
) {}
