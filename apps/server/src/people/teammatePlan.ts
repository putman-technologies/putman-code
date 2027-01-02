import {
  type EnvironmentId,
  MAX_TEAMMATES,
  PeopleError,
  type PersonSummary,
  STOKE_PLUS_PASS_AUDIENCE,
  STOKE_PLUS_PASS_ISSUER,
  STOKE_PLUS_PASS_TYP,
} from "@t3tools/contracts";
import { stokePlusPassPublicKey } from "@t3tools/shared/putmanPlusCloud";
import { verifyRelayJwt } from "@t3tools/shared/relayJwt";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const PassClaims = Schema.Struct({ server: Schema.String });

/**
 * Checked only when someone is added. People already here stay if the plan ends, so a failed card
 * never locks a teammate out of their work.
 */
export const authorizeTeammate = Effect.fn("teammatePlan.authorizeTeammate")(function* (input: {
  readonly pass: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly freeTeammates: boolean;
  readonly people: ReadonlyArray<PersonSummary>;
  readonly publicKey?: string;
}) {
  const active = input.people.filter((person) => person.removedAt === undefined).length;
  if (active >= MAX_TEAMMATES) return yield* new PeopleError({ reason: "teammate_limit" });
  if (input.freeTeammates) return;
  if (input.pass === undefined) return yield* new PeopleError({ reason: "plan_required" });
  const claims = yield* verifyRelayJwt(PassClaims, {
    publicKey: input.publicKey ?? stokePlusPassPublicKey,
    token: input.pass,
    typ: STOKE_PLUS_PASS_TYP,
    issuer: STOKE_PLUS_PASS_ISSUER,
    audience: STOKE_PLUS_PASS_AUDIENCE,
    maxTokenAge: "10 minutes",
  }).pipe(
    Effect.tapError((cause) => Effect.logWarning("Refused a Stoke Plus pass", { cause })),
    Effect.mapError(() => new PeopleError({ reason: "plan_required" })),
  );
  // A pass is for one server, so it can't be handed to someone else's.
  if (claims.server !== input.environmentId)
    return yield* new PeopleError({ reason: "plan_required" });
});
