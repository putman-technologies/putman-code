import * as AWS from "@alchemy.run/aws";
import * as Effect from "effect/Effect";

export const emailDomain = "putmantech.com";

/** Easy DKIM signs as putmantech.com; the domain's existing SPF, MX and DMARC stay untouched. */
export const EmailIdentity = AWS.SES.EmailIdentity("EmailIdentity", {
  emailIdentity: emailDomain,
});

export const Users = Effect.gen(function* () {
  const identity = yield* EmailIdentity;
  return yield* AWS.Cognito.UserPool("Users", {
    usernameAttributes: ["email"],
    autoVerifiedAttributes: ["email"],
    usernameCaseSensitive: false,
    // The password also derives the end-to-end key, so length matters more than character classes.
    passwordPolicy: {
      minimumLength: 10,
      requireLowercase: false,
      requireUppercase: false,
      requireNumbers: false,
      requireSymbols: false,
    },
    accountRecovery: [{ name: "verified_email", priority: 1 }],
    // Each user may turn on an authenticator app (TOTP); never SMS. Alchemy can't enable TOTP
    // itself, so `scripts/enable-totp-mfa.ts` runs first on each pool. This updates the pool in
    // place: only the pool name, sign-in attributes, case sensitivity or schema force a new pool.
    mfaConfiguration: "OPTIONAL",
    deletionProtection: true,
    tier: "LITE",
    emailConfiguration: {
      emailSendingAccount: "DEVELOPER",
      sourceArn: identity.identityArn,
      from: `PutmanPlus <no-reply@${emailDomain}>`,
    },
  });
});

/** Public app client: SRP keeps the password off the wire, so there is no client secret to ship. */
export const UsersClient = Effect.gen(function* () {
  const pool = yield* Users;
  return yield* AWS.Cognito.UserPoolClient("UsersClient", {
    userPoolId: pool.userPoolId,
    clientName: "putmancode",
    generateSecret: false,
    explicitAuthFlows: ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
    accessTokenValidity: 60,
    idTokenValidity: 60,
    refreshTokenValidity: 180,
    tokenValidityUnits: { accessToken: "minutes", idToken: "minutes", refreshToken: "days" },
    preventUserExistenceErrors: "ENABLED",
    enableTokenRevocation: true,
  });
});

export const Data = AWS.DynamoDB.Table("Data", {
  partitionKey: "pk",
  sortKey: "sk",
  attributes: { pk: "S", sk: "S", seq: "N" },
  localSecondaryIndexes: [
    { indexName: "bySeq", sortKey: "seq", projection: { ProjectionType: "ALL" } },
  ],
  billingMode: "PAY_PER_REQUEST",
  deletionProtectionEnabled: true,
  pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
  timeToLiveSpecification: { AttributeName: "expiresAt", Enabled: true },
});

export const SocketApi = AWS.ApiGatewayV2.Api("Sockets", {
  protocolType: "WEBSOCKET",
  routeSelectionExpression: "$request.body.action",
});

export const SocketStage = Effect.gen(function* () {
  const api = yield* SocketApi;
  return yield* AWS.ApiGatewayV2.Stage("SocketStage", {
    apiId: api.apiId,
    stageName: "v1",
    autoDeploy: true,
    defaultRouteSettings: { ThrottlingBurstLimit: 100, ThrottlingRateLimit: 50 },
  });
});

/** End-to-end encrypted chat backups; the cloud only ever stores ciphertext. */
export const ChatBlobs = AWS.S3.Bucket("ChatBlobs", {
  publicAccessBlock: {
    blockPublicAcls: true,
    blockPublicPolicy: true,
    ignorePublicAcls: true,
    restrictPublicBuckets: true,
  },
});
