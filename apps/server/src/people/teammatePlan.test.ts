import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import {
  EnvironmentId,
  PersonId,
  STOKE_PLUS_PASS_AUDIENCE,
  STOKE_PLUS_PASS_ISSUER,
  STOKE_PLUS_PASS_TYP,
} from "@t3tools/contracts";
import { signRelayJwt } from "@t3tools/shared/relayJwt";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect has no Ed25519 key generation.
import * as NodeCrypto from "node:crypto";

import { authorizeTeammate } from "./teammatePlan.ts";

const pair = () =>
  NodeCrypto.generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
const ours = pair();
const here = EnvironmentId.make("server-here");
const people = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    personId: PersonId.make(`person-${index}`),
    name: `Person ${index}`,
  }));
const sign = (server: string, privateKey = ours.privateKey) =>
  signRelayJwt({
    privateKey,
    typ: STOKE_PLUS_PASS_TYP,
    payload: {
      iss: STOKE_PLUS_PASS_ISSUER,
      aud: STOKE_PLUS_PASS_AUDIENCE,
      sub: "account",
      server,
      iat: 0,
      exp: 600,
    },
  });
const check = (pass: string | undefined, count = 0, freeTeammates = false) =>
  authorizeTeammate({
    pass,
    environmentId: here,
    freeTeammates,
    people: people(count),
    publicKey: ours.publicKey,
  }).pipe(
    Effect.as("allowed"),
    Effect.catchTags({ PeopleError: (error) => Effect.succeed(error.reason) }),
  );

it.layer(NodePlatformCrypto.layer)("authorizeTeammate", (it) => {
  it.effect("takes a current pass signed for this server and no other", () =>
    Effect.gen(function* () {
      const pass = yield* sign(here);
      expect(yield* check(pass)).toBe("allowed");
      expect(yield* check(undefined)).toBe("plan_required");
      expect(yield* check(yield* sign("server-elsewhere"))).toBe("plan_required");
      expect(yield* check(yield* sign(here, pair().privateKey))).toBe("plan_required");
      yield* TestClock.adjust("12 minutes");
      expect(yield* check(pass)).toBe("plan_required");
    }),
  );

  it.effect("needs no pass where people were already free, and keeps the limit everywhere", () =>
    Effect.gen(function* () {
      expect(yield* check(undefined, 2, true)).toBe("allowed");
      expect(yield* check(undefined, 3, true)).toBe("teammate_limit");
      expect(yield* check(yield* sign(here), 3)).toBe("teammate_limit");
    }),
  );
});
