// oxlint-disable effecttsgo/node-builtin-import -- APNs speaks only HTTP/2, which Effect's client and this server's fetch (pinned to HTTP/1.1) do not; its ES256 token needs node:crypto
import * as NodeCrypto from "node:crypto";
import * as NodeHttp2 from "node:http2";

import type { ApnsEnvironment } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { LiveActivityPush } from "./liveActivities.ts";
import type { ApnsNotification } from "./pushAlerts.ts";

const APNS_HTTP_TIMEOUT = "10 seconds";
const APNS_ORIGINS: Readonly<Record<ApnsEnvironment, string>> = {
  production: "https://api.push.apple.com",
  development: "https://api.sandbox.push.apple.com",
};
// Apple accepts a provider token for an hour and refuses a new one more often than every 20 minutes.
const PROVIDER_TOKEN_LIFETIME_MS = 40 * 60 * 1000;
// An idle connection is closed after this; the next alert opens a new one.
const SESSION_IDLE_MS = 10 * 60 * 1000;

/** The file name Apple gives a downloaded push key: `AuthKey_<10-character key id>.p8`. */
const APNS_KEY_FILE_NAME = /^AuthKey_([A-Z0-9]{10})\.p8$/;

export function apnsKeyIdFromFileName(fileName: string): Option.Option<string> {
  const match = APNS_KEY_FILE_NAME.exec(fileName);
  return match?.[1] === undefined ? Option.none() : Option.some(match[1]);
}

/** An Apple push key (.p8), the key id from its file name, and the team that made it. */
export interface ApnsKey {
  readonly keyId: string;
  readonly teamId: string;
  readonly privateKey: string;
}

/** Some only when the file holds an elliptic-curve private key, as Apple's push keys are. */
export function decodeApnsKey(input: ApnsKey): Option.Option<ApnsKey> {
  try {
    const key = NodeCrypto.createPrivateKey(input.privateKey);
    return key.asymmetricKeyType === "ec" ? Option.some(input) : Option.none();
  } catch {
    return Option.none();
  }
}

/** The signed JWT APNs takes as the bearer token of every request (token-based auth). */
function signApnsProviderToken(key: ApnsKey, issuedAtSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: key.keyId })).toString(
    "base64url",
  );
  const claims = Buffer.from(JSON.stringify({ iss: key.teamId, iat: issuedAtSeconds })).toString(
    "base64url",
  );
  const signature = NodeCrypto.sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: key.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${claims}.${signature.toString("base64url")}`;
}

export class ApnsSendError extends Schema.TaggedError<ApnsSendError>()("ApnsSendError", {
  operation: Schema.Literals(["authorize", "send"]),
  status: Schema.NullOr(Schema.Number),
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    const status = this.status === null ? "" : ` (HTTP ${this.status})`;
    return `Apple push ${this.operation} failed${status}${this.detail ? `: ${this.detail}` : ""}.`;
  }
}

export interface ApnsRequest {
  readonly origin: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface ApnsResponse {
  readonly status: number;
  readonly body: string;
}

/** One HTTP/2 POST to Apple; a service so tests can stand in for Apple. */
export class ApnsTransport extends Context.Service<
  ApnsTransport,
  { readonly post: (request: ApnsRequest) => Effect.Effect<ApnsResponse, ApnsSendError> }
>()("t3/push/ApnsSender/ApnsTransport") {}

/** Keeps one HTTP/2 connection per Apple host, as Apple asks, and reopens it after it closes. */
export const layerNodeTransport = Layer.effect(
  ApnsTransport,
  Effect.gen(function* () {
    const sessions = new Map<string, NodeHttp2.ClientHttp2Session>();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const session of sessions.values()) session.close();
        sessions.clear();
      }),
    );

    const sessionFor = (origin: string): NodeHttp2.ClientHttp2Session => {
      const existing = sessions.get(origin);
      if (existing !== undefined && !existing.closed && !existing.destroyed) return existing;
      const session = NodeHttp2.connect(origin);
      const forget = () => {
        if (sessions.get(origin) === session) sessions.delete(origin);
      };
      // A connection error fails the streams on it; without a listener it would crash the server.
      session.on("error", forget);
      session.on("goaway", forget);
      session.on("close", forget);
      session.setTimeout(SESSION_IDLE_MS, () => session.close());
      session.unref();
      sessions.set(origin, session);
      return session;
    };

    const post = (request: ApnsRequest) =>
      Effect.callback<ApnsResponse, ApnsSendError>((resume) => {
        let stream: NodeHttp2.ClientHttp2Stream;
        try {
          stream = sessionFor(request.origin).request({
            ":method": "POST",
            ":path": request.path,
            "content-type": "application/json",
            ...request.headers,
          });
        } catch (cause) {
          resume(Effect.fail(new ApnsSendError({ operation: "send", status: null, cause })));
          return;
        }
        let status = 0;
        const chunks: Buffer[] = [];
        stream.on("response", (headers) => {
          status = Number(headers[":status"] ?? 0);
        });
        stream.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        });
        stream.on("end", () => {
          resume(Effect.succeed({ status, body: Buffer.concat(chunks).toString("utf8") }));
        });
        stream.on("error", (cause) => {
          resume(Effect.fail(new ApnsSendError({ operation: "send", status: null, cause })));
        });
        stream.end(request.body);
        return Effect.sync(() => {
          if (!stream.closed) stream.close(NodeHttp2.constants.NGHTTP2_CANCEL);
        });
      }).pipe(
        Effect.timeout(APNS_HTTP_TIMEOUT),
        Effect.catchTags({
          TimeoutError: (cause) =>
            Effect.fail(
              new ApnsSendError({ operation: "send", status: null, detail: "timed out", cause }),
            ),
        }),
      );

    return ApnsTransport.of({ post });
  }),
);

const decodeApnsError = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ reason: Schema.optional(Schema.String) })),
);

function apnsReason(body: string): string | undefined {
  const decoded = decodeApnsError(body);
  return Option.isSome(decoded) ? decoded.value.reason : undefined;
}

/**
 * True only when Apple says the app is gone from the phone (410 Unregistered). BadDeviceToken also
 * comes from sending to the wrong environment, which must not forget the phone.
 */
export function isUnregisteredApnsResponse(status: number, body: string): boolean {
  return status === 410 || (status >= 400 && apnsReason(body) === "Unregistered");
}

/** The payload is plain strings, so encoding it cannot throw. */
function apnsRequestBody(notification: ApnsNotification): string {
  return JSON.stringify(notification.payload);
}

export interface ApnsDevice {
  readonly token: string;
  /** The app's bundle id. */
  readonly topic: string;
  readonly environment: ApnsEnvironment;
}

/** APNs sends for one push key; the provider token is reused until it is 40 minutes old. */
export const makeApnsSender = Effect.fn("ApnsSender.make")(function* (key: ApnsKey) {
  const transport = yield* ApnsTransport;
  let cached: { readonly token: string; readonly issuedAtMs: number } | undefined;

  const providerToken = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if (cached !== undefined && nowMs - cached.issuedAtMs < PROVIDER_TOKEN_LIFETIME_MS) {
      return cached.token;
    }
    const token = yield* Effect.try({
      try: () => signApnsProviderToken(key, Math.floor(nowMs / 1000)),
      catch: (cause) =>
        new ApnsSendError({
          operation: "authorize",
          status: null,
          detail: "the Apple push key could not sign",
          cause,
        }),
    });
    cached = { token, issuedAtMs: nowMs };
    return token;
  });

  const post = Effect.fn("ApnsSender.post")(function* (
    device: ApnsDevice,
    request: {
      readonly topic: string;
      readonly pushType: "alert" | "liveactivity";
      readonly priority: 5 | 10;
      readonly ttlSeconds: number;
      readonly collapseId?: string;
      readonly body: string;
    },
  ) {
    const token = yield* providerToken;
    const nowMs = yield* Clock.currentTimeMillis;
    const response = yield* transport.post({
      origin: APNS_ORIGINS[device.environment],
      path: `/3/device/${encodeURIComponent(device.token)}`,
      headers: {
        authorization: `bearer ${token}`,
        "apns-topic": request.topic,
        "apns-push-type": request.pushType,
        "apns-priority": String(request.priority),
        "apns-expiration": String(Math.floor(nowMs / 1000) + request.ttlSeconds),
        ...(request.collapseId === undefined ? {} : { "apns-collapse-id": request.collapseId }),
      },
      body: request.body,
    });
    if (response.status >= 200 && response.status < 300) {
      return { unregistered: false } as const;
    }
    const reason = apnsReason(response.body);
    if (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken") cached = undefined;
    if (isUnregisteredApnsResponse(response.status, response.body)) {
      return { unregistered: true } as const;
    }
    return yield* new ApnsSendError({ operation: "send", status: response.status, detail: reason });
  });

  /** Resolves `unregistered: true` when the device token should be forgotten. */
  const send = (device: ApnsDevice, notification: ApnsNotification) =>
    post(device, {
      topic: device.topic,
      pushType: "alert",
      priority: 10,
      ttlSeconds: notification.ttlSeconds,
      collapseId: notification.collapseId,
      body: apnsRequestBody(notification),
    });

  /**
   * PutmanCode: starts, updates or ends a Live Activity. `device.token` is the phone's push-to-start
   * token for a start and the card's own token otherwise; `unregistered: true` means it is gone.
   */
  const sendLiveActivity = (device: ApnsDevice, push: LiveActivityPush) =>
    post(device, {
      topic: `${device.topic}.push-type.liveactivity`,
      pushType: "liveactivity",
      priority: push.priority,
      ttlSeconds: push.ttlSeconds,
      body: JSON.stringify(push.payload),
    });

  return { keyId: key.keyId, send, sendLiveActivity };
});

export type ApnsSender = Effect.Success<ReturnType<typeof makeApnsSender>>;
