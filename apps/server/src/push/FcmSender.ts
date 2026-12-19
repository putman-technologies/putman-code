// oxlint-disable effecttsgo/node-builtin-import -- Effect has no RSA signing; Google's OAuth needs an RS256 JWT
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { FcmMessage } from "./pushAlerts.ts";

const FCM_HTTP_TIMEOUT = "10 seconds";

/** The fields of a Firebase service-account key file this server needs. */
export const FcmServiceAccount = Schema.Struct({
  project_id: Schema.NonEmptyString,
  client_email: Schema.NonEmptyString,
  private_key: Schema.NonEmptyString,
});
export type FcmServiceAccount = typeof FcmServiceAccount.Type;

export const decodeFcmServiceAccount = Schema.decodeUnknownOption(
  Schema.fromJsonString(FcmServiceAccount),
);

const decodeAccessToken = Schema.decodeUnknownEffect(
  Schema.Struct({
    access_token: Schema.NonEmptyString,
    expires_in: Schema.optional(Schema.Number),
  }),
);

const decodeFcmError = Schema.decodeUnknownOption(
  Schema.Struct({
    error: Schema.Struct({
      status: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      details: Schema.optional(
        Schema.Array(
          Schema.Struct({
            "@type": Schema.optional(Schema.String),
            errorCode: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  }),
);

export class FcmSendError extends Schema.TaggedError<FcmSendError>()("FcmSendError", {
  operation: Schema.Literals(["authorize", "send"]),
  status: Schema.NullOr(Schema.Number),
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    const status = this.status === null ? "" : ` (HTTP ${this.status})`;
    return `Firebase ${this.operation} failed${status}${this.detail ? `: ${this.detail}` : ""}.`;
  }
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

/** The signed JWT Google trades for an FCM access token (service-account OAuth flow). */
export function signFcmAssertion(account: FcmServiceAccount, issuedAtSeconds: number): string {
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(
    JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: issuedAtSeconds,
      exp: issuedAtSeconds + 3600,
    }),
  );
  const signer = NodeCrypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  signer.end();
  return `${header}.${claims}.${signer.sign(account.private_key).toString("base64url")}`;
}

/**
 * True only for FCM's UNREGISTERED code (app uninstalled or data cleared). INVALID_ARGUMENT and a
 * bare 404 also come from a bad payload or a wrong project id, which must not forget every phone.
 */
export function isUnregisteredFcmResponse(status: number, body: unknown): boolean {
  if (status < 400) return false;
  const decoded = decodeFcmError(body);
  if (Option.isNone(decoded)) return false;
  return (
    decoded.value.error.details?.some(
      (detail) =>
        detail["@type"] === "type.googleapis.com/google.firebase.fcm.v1.FcmError" &&
        detail.errorCode === "UNREGISTERED",
    ) === true
  );
}

function fcmErrorDetail(body: unknown): string | undefined {
  const decoded = decodeFcmError(body);
  return Option.isSome(decoded)
    ? (decoded.value.error.message ?? decoded.value.error.status)
    : undefined;
}

/** FCM HTTP v1 sends for one service account; the access token is cached and dropped on a 401. */
export const makeFcmSender = Effect.fn("FcmSender.make")(function* (account: FcmServiceAccount) {
  const client = yield* HttpClient.HttpClient;
  let cached: { readonly token: string; readonly expiresAtMs: number } | undefined;

  const authorize = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if (cached !== undefined && cached.expiresAtMs > nowMs) return cached.token;
    const assertion = yield* Effect.try({
      try: () => signFcmAssertion(account, Math.floor(nowMs / 1000)),
      catch: (cause) =>
        new FcmSendError({
          operation: "authorize",
          status: null,
          detail: "the service-account private key could not sign",
          cause,
        }),
    });
    const response = yield* client
      .execute(
        HttpClientRequest.post("https://oauth2.googleapis.com/token").pipe(
          HttpClientRequest.bodyUrlParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion,
          }),
        ),
      )
      .pipe(
        Effect.timeout(FCM_HTTP_TIMEOUT),
        Effect.mapError(
          (cause) => new FcmSendError({ operation: "authorize", status: null, cause }),
        ),
      );
    if (response.status !== 200) {
      const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
      return yield* new FcmSendError({
        operation: "authorize",
        status: response.status,
        detail: fcmErrorDetail(body),
      });
    }
    const body = yield* response.json.pipe(
      Effect.timeout(FCM_HTTP_TIMEOUT),
      Effect.flatMap(decodeAccessToken),
      Effect.mapError(
        (cause) => new FcmSendError({ operation: "authorize", status: response.status, cause }),
      ),
    );
    const lifetimeMs = (body.expires_in ?? 3600) * 1000;
    cached = { token: body.access_token, expiresAtMs: nowMs + lifetimeMs - 5 * 60 * 1000 };
    return body.access_token;
  });

  /** Resolves `unregistered: true` when the device token should be forgotten. */
  const send = Effect.fn("FcmSender.send")(function* (message: FcmMessage) {
    const accessToken = yield* authorize;
    const response = yield* HttpClientRequest.post(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
    ).pipe(
      HttpClientRequest.bearerToken(accessToken),
      HttpClientRequest.bodyJson({ message }),
      Effect.flatMap(client.execute),
      Effect.timeout(FCM_HTTP_TIMEOUT),
      Effect.mapError((cause) => new FcmSendError({ operation: "send", status: null, cause })),
    );
    if (response.status >= 200 && response.status < 300) {
      return { unregistered: false } as const;
    }
    if (response.status === 401) cached = undefined;
    const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
    if (isUnregisteredFcmResponse(response.status, body)) {
      return { unregistered: true } as const;
    }
    return yield* new FcmSendError({
      operation: "send",
      status: response.status,
      detail: fcmErrorDetail(body),
    });
  });

  return { projectId: account.project_id, send };
});

export type FcmSender = Effect.Success<ReturnType<typeof makeFcmSender>>;
