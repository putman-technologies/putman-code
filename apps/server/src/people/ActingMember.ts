import type { PersonId } from "@t3tools/contracts";
import { PersonForgeCredential } from "@t3tools/source-control-core/server/PersonForgeCredential";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";

import * as ServerConfig from "../config.ts";
import * as PersonGit from "../vcs/PersonGit.ts";
import * as PersonEnvironment from "./PersonEnvironment.ts";

/** The member a call runs for. Absent for the owner, whose calls run as they always have. */
export interface ActingMember {
  readonly personId: PersonId;
  /** Their own token for a GitHub host, from their env file. */
  readonly gitHubToken: (host: string) => Effect.Effect<Option.Option<Redacted.Redacted<string>>>;
}

export const ActingMember = Context.Reference<ActingMember | undefined>(
  "t3/people/ActingMember/ActingMember",
  { defaultValue: () => undefined },
);

/** Builds the ActingMember for a person from the server's people folders. */
export const makeActingMembers = Effect.gen(function* () {
  const folders = PersonEnvironment.peopleFolders(
    yield* Path.Path,
    (yield* ServerConfig.ServerConfig).stateDir,
  );
  const fileSystem = yield* FileSystem.FileSystem;
  return (personId: PersonId): ActingMember => ({
    personId,
    gitHubToken: (host) =>
      PersonEnvironment.personGitHubToken(folders, personId, host).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      ),
  });
});

/**
 * Each member's ActingMember, for services that act for whichever person calls them. Unless the
 * server provides `layer`, no member has a token, so their forge writes are refused.
 */
export const ActingMembers = Context.Reference<(personId: PersonId) => ActingMember>(
  "t3/people/ActingMember/ActingMembers",
  { defaultValue: () => (personId) => ({ personId, gitHubToken: () => Effect.succeedNone }) },
);

export const layer = Layer.effect(ActingMembers, makeActingMembers);

/**
 * Runs work any viewer's call may start and every viewer shares, such as status polls and their
 * background fetches, as the server rather than as the member whose call happened to start it.
 */
export const asServer = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  effect.pipe(
    Effect.provideService(ActingMember, undefined),
    Effect.provideService(PersonGit.PersonGit, null),
  );

/** Runs `effect` for `member`, or unchanged for the owner. */
export const actingAs =
  (member: ActingMember | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    member === undefined ? effect : Effect.provideService(effect, ActingMember, member);

/**
 * Runs a write to a forge or tracker. A member's write carries their own GitHub token and fails
 * with `refuse` when the forge is not GitHub or, for a known `host`, they have no token there, so
 * it never goes out under the owner's sign-in.
 */
export const forgeWrite =
  <E2>(refuse: (detail: string) => E2) =>
  (kind: string, host?: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | E2, R> =>
    Effect.gen(function* () {
      const member = yield* ActingMember;
      if (member === undefined) return yield* effect;
      const where = host ?? "this forge";
      if (kind !== "github") {
        return yield* Effect.fail(
          refuse(
            `Changes on ${where} would be made with the environment owner's sign-in, so a teammate can only change things on GitHub, with their own token.`,
          ),
        );
      }
      if (host !== undefined && Option.isNone(yield* member.gitHubToken(host))) {
        return yield* Effect.fail(
          refuse(
            `Changes on ${host} need your own GitHub token. Ask the environment's owner to put GH_TOKEN in your env file (people/${member.personId}/env on the server), so they are not made with the owner's sign-in.`,
          ),
        );
      }
      // Its own rate-limit and batch scope, so no request is batched with the owner's.
      return yield* effect.pipe(
        Effect.provideService(PersonForgeCredential, { token: member.gitHubToken }),
        Effect.provideService(SourceControlRateLimit.CredentialScope, `person:${member.personId}`),
      );
    });
