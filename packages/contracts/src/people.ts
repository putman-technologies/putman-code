import * as Schema from "effect/Schema";

import { NonNegativeInt, PersonId, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * People an environment's owner added. The owner is nobody's row: a session, thread or message
 * without a person is the owner's. Members see only the projects shared with them.
 */
export const PersonName = TrimmedNonEmptyString.check(Schema.isMaxLength(80));
export type PersonName = typeof PersonName.Type;

export const PersonEmail = TrimmedNonEmptyString.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^[^\s@]+@[^\s@]+$/),
);
export type PersonEmail = typeof PersonEmail.Type;

export const PersonSummary = Schema.Struct({
  personId: PersonId,
  name: PersonName,
  /** Sent to the owner's sessions only. */
  email: Schema.optionalKey(PersonEmail),
  /** Sent to the owner's sessions only. */
  sharedProjectIds: Schema.optionalKey(Schema.Array(ProjectId)),
  /** A removed member keeps a row so the threads and messages they left still name them. */
  removedAt: Schema.optionalKey(Schema.DateTimeUtc),
  /** Sent to the owner's sessions only: the server path of the member's env file. */
  envFile: Schema.optionalKey(Schema.String),
});
export type PersonSummary = typeof PersonSummary.Type;

/** The whole directory, sent again on every change; it stays small. */
export const PeopleDirectory = Schema.Struct({
  revision: NonNegativeInt,
  /** The member this session is signed in as. Absent: the owner. */
  selfPersonId: Schema.optionalKey(PersonId),
  people: Schema.Array(PersonSummary),
});
export type PeopleDirectory = typeof PeopleDirectory.Type;

export const PeopleMutation = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("add"),
    name: PersonName,
    email: Schema.optionalKey(PersonEmail),
  }),
  Schema.Struct({
    operation: Schema.Literal("rename"),
    personId: PersonId,
    name: PersonName,
  }),
  /** Also ends the member's sessions and unused invites. */
  Schema.Struct({
    operation: Schema.Literal("remove"),
    personId: PersonId,
  }),
  Schema.Struct({
    operation: Schema.Literal("share"),
    personId: PersonId,
    projectId: ProjectId,
  }),
  Schema.Struct({
    operation: Schema.Literal("unshare"),
    personId: PersonId,
    projectId: ProjectId,
  }),
]);
export type PeopleMutation = typeof PeopleMutation.Type;

export class PeopleError extends Schema.TaggedError<PeopleError>()("PeopleError", {
  reason: Schema.Literals(["unknown_person", "unknown_project", "unavailable"]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unknown_person":
        return "That person is not on this environment, or was removed.";
      case "unknown_project":
        return "That project is not on this environment.";
      case "unavailable":
        return "People could not be read or saved.";
    }
  }
}

/**
 * Drivers whose sign-ins live in a person's own folder. An instance of any other driver would run
 * on the environment owner's sign-ins, so it cannot belong to a person yet.
 */
export const isPersonBindableDriver = (driver: string): boolean =>
  driver === "claudeAgent" || driver === "codex";
