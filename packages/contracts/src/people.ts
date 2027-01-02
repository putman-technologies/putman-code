import * as Schema from "effect/Schema";

import { NonNegativeInt, PersonId, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { StokePlusPass } from "./putmanPlus.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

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
  /**
   * Threads are private to whoever started them until they tag someone: `to` on a help request,
   * `tags` on `help.subscribe`, and `help.untag`. Absent: everyone on a shared project sees them.
   */
  privateThreads: Schema.optionalKey(Schema.Boolean),
  /**
   * Sent to the owner's sessions only. `needsPass`: adding someone takes a Stoke Plus pass.
   * Absent: an older server, which adds anyone.
   */
  plan: Schema.optionalKey(Schema.Struct({ needsPass: Schema.Boolean, limit: NonNegativeInt })),
});
export type PeopleDirectory = typeof PeopleDirectory.Type;

export const PeopleMutation = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("add"),
    name: PersonName,
    email: Schema.optionalKey(PersonEmail),
    /** From the owner's Stoke account; see `plan.needsPass`. */
    pass: Schema.optionalKey(StokePlusPass),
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

/** How many people an owner can have on one environment at once. */
export const MAX_TEAMMATES = 3;

export class PeopleError extends Schema.TaggedError<PeopleError>()("PeopleError", {
  reason: Schema.Literals([
    "unknown_person",
    "unknown_project",
    "unavailable",
    "plan_required",
    "teammate_limit",
  ]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unknown_person":
        return "That person is not on this environment, or was removed.";
      case "unknown_project":
        return "That project is not on this environment.";
      case "unavailable":
        return "People could not be read or saved.";
      case "plan_required":
        return "Adding people takes Stoke Plus. Update Stoke, sign in to your Stoke account and try again.";
      case "teammate_limit":
        return `You can have up to ${MAX_TEAMMATES} people. Remove someone first.`;
    }
  }
}

/**
 * Drivers whose sign-ins live in a person's own folder. An instance of any other driver would run
 * on the environment owner's sign-ins, so it cannot belong to a person yet.
 */
export const isPersonBindableDriver = (driver: string): boolean =>
  driver === "claudeAgent" || driver === "codex";

/**
 * The agents a member may add for themselves. One of each: its sign-in lives in the member's own
 * folder, beside the rules the owner wrote there, so a second one would share the first's sign-in.
 */
export const OwnAgentDriver = Schema.Literals(["claudeAgent", "codex"]);
export type OwnAgentDriver = typeof OwnAgentDriver.Type;

/** A member adds their own Claude or ChatGPT, or removes one that is theirs. */
export const OwnAgentMutation = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("add"), driver: OwnAgentDriver }),
  Schema.Struct({ operation: Schema.Literal("remove"), instanceId: ProviderInstanceId }),
]);
export type OwnAgentMutation = typeof OwnAgentMutation.Type;

export const OwnAgentResult = Schema.Struct({ instanceId: ProviderInstanceId });
export type OwnAgentResult = typeof OwnAgentResult.Type;

export class OwnAgentError extends Schema.TaggedError<OwnAgentError>()("OwnAgentError", {
  reason: Schema.Literals(["owner", "already_added", "unavailable"]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "owner":
        return "The owner adds agents in Settings → Providers.";
      case "already_added":
        return "You already have this agent here.";
      case "unavailable":
        return "Your agents could not be saved.";
    }
  }
}
