import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PersonId,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { PullRequestMergeMethod, RepoWorkflow } from "./pullRequest.ts";

/**
 * Merge and Deploy on a chat: the chat's header merges its pull request and runs the project's
 * deploy workflow on GitHub. Each merge and deploy leaves an event on the thread, so everyone who
 * can see the thread sees who shipped what. A deploy event follows its workflow run until GitHub
 * says it finished.
 */

/** The project's deploy workflow, picked once in the project's settings. */
export const ProjectDeployWorkflow = Schema.Struct({
  id: PositiveInt,
  name: Schema.String,
  /** The file name under .github/workflows. */
  file: TrimmedNonEmptyString,
});
export type ProjectDeployWorkflow = typeof ProjectDeployWorkflow.Type;

export const ShipMerge = Schema.Struct({
  number: PositiveInt,
  url: TrimmedNonEmptyString,
  title: Schema.String,
  baseBranch: Schema.String,
  method: Schema.NullOr(PullRequestMergeMethod),
});
export type ShipMerge = typeof ShipMerge.Type;

/** `unknown`: the run could not be found or read for too long, so it is no longer followed. */
export const ShipDeployStatus = Schema.Literals(["queued", "in_progress", "completed", "unknown"]);
export type ShipDeployStatus = typeof ShipDeployStatus.Type;

export const ShipDeploy = Schema.Struct({
  /** As the chat asked for it: absent lets the server pick the project's own host. */
  host: Schema.optionalKey(TrimmedNonEmptyString),
  repository: TrimmedNonEmptyString,
  workflowId: PositiveInt,
  workflowName: Schema.String,
  workflowFile: Schema.String,
  /** The branch it ran on: the repository's default branch. */
  ref: Schema.String,
  inputs: Schema.Record(Schema.String, Schema.String),
  /** Null when the host did not say which run it started. */
  runId: Schema.NullOr(PositiveInt),
  runNumber: Schema.NullOr(PositiveInt),
  url: TrimmedNonEmptyString,
  status: ShipDeployStatus,
  /** GitHub's conclusion once completed: success, failure, cancelled... */
  conclusion: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(IsoDateTime),
});
export type ShipDeploy = typeof ShipDeploy.Type;

const shipEventFields = {
  eventId: TrimmedNonEmptyString,
  threadId: ThreadId,
  projectId: ProjectId,
  /** Absent: the owner. */
  actorPersonId: Schema.optionalKey(PersonId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};

export const ShipEvent = Schema.Union([
  Schema.Struct({ ...shipEventFields, kind: Schema.Literal("merged"), merge: ShipMerge }),
  Schema.Struct({ ...shipEventFields, kind: Schema.Literal("deploy"), deploy: ShipDeploy }),
]);
export type ShipEvent = typeof ShipEvent.Type;

/** Every event the session may see, oldest first, sent again on each change. */
export const ShipEvents = Schema.Struct({
  revision: NonNegativeInt,
  events: Schema.Array(ShipEvent),
});
export type ShipEvents = typeof ShipEvents.Type;

/** Sent after the chat's pull request merged, so the chat records it. */
export const ShipRecordMergeInput = Schema.Struct({
  threadId: ThreadId,
  merge: ShipMerge,
});
export type ShipRecordMergeInput = typeof ShipRecordMergeInput.Type;

export const ShipDeployRequest = Schema.Union([
  /** The workflows that can run by hand on the default branch, with their inputs. */
  Schema.Struct({ kind: Schema.Literal("list") }),
  Schema.Struct({
    kind: Schema.Literal("run"),
    workflowId: PositiveInt,
    inputs: Schema.Record(Schema.String, Schema.String),
  }),
]);
export type ShipDeployRequest = typeof ShipDeployRequest.Type;

export const ShipDeployInput = Schema.Struct({
  /** The chat it runs from. Without one, only the owner lists workflows, for the project's settings. */
  threadId: Schema.optionalKey(ThreadId),
  projectId: ProjectId,
  host: Schema.optional(TrimmedNonEmptyString),
  repository: TrimmedNonEmptyString,
  request: ShipDeployRequest,
});
export type ShipDeployInput = typeof ShipDeployInput.Type;

export const ShipDeployResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("list"),
    /** The default branch the workflow would run on. */
    base: Schema.String,
    workflows: Schema.Array(RepoWorkflow),
  }),
  Schema.Struct({ kind: Schema.Literal("dispatched"), event: ShipEvent }),
]);
export type ShipDeployResult = typeof ShipDeployResult.Type;

export class ShipError extends Schema.TaggedError<ShipError>()("ShipError", {
  reason: Schema.Literals(["unknown_thread", "not_allowed", "failed", "unavailable"]),
  /** What the host said, for `failed`. */
  detail: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unknown_thread":
        return "That thread is not on this environment, or was deleted.";
      case "not_allowed":
        return "Only the person who started this thread and the owner can merge or deploy from it.";
      case "failed":
        return this.detail ?? "GitHub refused the request.";
      case "unavailable":
        return "Merges and deploys could not be read or saved.";
    }
  }
}

/** The thread's events, oldest first. */
export function shipEventsForThread(
  events: ReadonlyArray<ShipEvent>,
  threadId: string,
): ReadonlyArray<ShipEvent> {
  return events.filter((event) => event.threadId === threadId);
}

/** The thread's newest deploy that has not finished, or null. */
export function runningDeploy(
  events: ReadonlyArray<ShipEvent>,
  threadId: string,
): Extract<ShipEvent, { kind: "deploy" }> | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event === undefined || event.threadId !== threadId || event.kind !== "deploy") continue;
    return event.deploy.status === "queued" || event.deploy.status === "in_progress" ? event : null;
  }
  return null;
}
