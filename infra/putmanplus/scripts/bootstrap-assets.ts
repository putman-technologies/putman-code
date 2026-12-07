// @effect-diagnostics globalConsole:off globalConsoleInEffect:off processEnvInEffect:off anyUnknownInErrorContext:off - A one-shot operator script.
// `alchemy provider aws bootstrap` only accepts SSO or console-login profiles. This creates the
// same assets bucket from access keys in AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION.
import * as AWS from "@alchemy.run/aws";
import * as Credentials from "@distilled.cloud/aws/Credentials";
import * as Endpoint from "@distilled.cloud/aws/Endpoint";
import * as Region from "@distilled.cloud/aws/Region";
import * as STS from "@distilled.cloud/aws/sts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

const region = process.env.AWS_REGION ?? "us-east-1";
const client = Layer.mergeAll(
  Credentials.fromEnv(),
  Region.of(region),
  Endpoint.fromEnv(),
  FetchHttpClient.layer,
);

const program = Effect.gen(function* () {
  const { Account } = yield* STS.getCallerIdentity({});
  if (!Account) return yield* Effect.die("STS returned no account id.");
  const credentials = yield* Credentials.Credentials;
  const result = yield* AWS.bootstrap().pipe(
    Effect.provideService(
      AWS.AWSEnvironment,
      Effect.succeed({ accountId: Account, region, credentials }) as never,
    ),
  );
  console.log(result.created ? "Created assets bucket." : "Assets bucket already exists.");
});

await Effect.runPromise(program.pipe(Effect.provide(client)) as Effect.Effect<void>);
