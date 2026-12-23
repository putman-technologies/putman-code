// oxlint-disable effecttsgo/global-console-in-effect -- A one-shot operator script.
// Offers authenticator-app (TOTP) 2-step sign-in on the PutmanPlus user pool, in place: users,
// passwords and app clients stay. Alchemy's UserPool has no TOTP switch, so run this once per
// pool before the deploy that sets mfaConfiguration: "OPTIONAL" in src/resources.ts.
//
//   node scripts/enable-totp-mfa.ts <userPoolId>           # shows the change
//   node scripts/enable-totp-mfa.ts <userPoolId> --apply   # makes it
//
// Credentials come from AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION, as for deploys.
import * as Cognito from "@distilled.cloud/aws/cognito-identity-provider";
import * as Credentials from "@distilled.cloud/aws/Credentials";
import * as Endpoint from "@distilled.cloud/aws/Endpoint";
import * as Region from "@distilled.cloud/aws/Region";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { totpMfaUpdate } from "../src/mfa.ts";

const userPoolId = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const apply = process.argv.includes("--apply");
if (!userPoolId) throw new Error("Usage: node scripts/enable-totp-mfa.ts <userPoolId> [--apply]");

const client = Layer.mergeAll(
  Credentials.fromEnv(),
  Region.of(process.env.AWS_REGION ?? "us-east-1"),
  Endpoint.fromEnv(),
  FetchHttpClient.layer,
);

const program = Effect.gen(function* () {
  const current = yield* Cognito.getUserPoolMfaConfig({ UserPoolId: userPoolId });
  console.log("Now:", current);
  const update = totpMfaUpdate(userPoolId, current);
  if (!update) {
    console.log("Authenticator apps are already on. Nothing to do.");
    return;
  }
  console.log("SetUserPoolMfaConfig:", update);
  if (!apply) {
    console.log("Dry run. Run again with --apply to send it.");
    return;
  }
  const result = yield* Cognito.setUserPoolMfaConfig(update);
  console.log("Done:", result);
});

await Effect.runPromise(program.pipe(Effect.provide(client)));
