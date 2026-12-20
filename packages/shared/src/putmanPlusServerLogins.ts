import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * PutmanPlus server sign-in. A device that has no servers yet (a new phone) asks; a device that is
 * signed in to the servers (the desktop app) answers with a one-time pairing link per server. Both
 * travel end-to-end encrypted in the account's `secret` collection, so only devices holding the
 * account key can read them. The owner chose this to be automatic: no approval prompt.
 */

const REQUEST_PREFIX = "connect-request:";
const GRANT_PREFIX = "connect-grant:";

/** A device answers a request only while it is fresh, since pairing links last minutes. */
const SERVER_LOGIN_REQUEST_FRESH_MS = 30 * 60 * 1000;
/** How long a device leaves a server that failed to pair before trying it again. */
export const SERVER_LOGIN_RETRY_MS = 6 * 60 * 60 * 1000;
/** How often a device in use asks again, so servers added later reach it too. */
export const SERVER_LOGIN_REASK_MS = 15 * 60 * 1000;

// Item ids allow only [A-Za-z0-9._:@/+=-]; device and environment ids may hold other characters.
function idPart(value: string): string {
  return [...value]
    .map((char) => (/[A-Za-z0-9.-]/.test(char) ? char : `_${char.codePointAt(0)!.toString(16)}_`))
    .join("");
}

export const serverLoginRequestId = (deviceId: string) => `${REQUEST_PREFIX}${idPart(deviceId)}`;

export const serverLoginGrantId = (deviceId: string, environmentId: string) =>
  `${GRANT_PREFIX}${idPart(deviceId)}:${idPart(environmentId)}`;

export const isServerLoginRequestId = (id: string) => id.startsWith(REQUEST_PREFIX);

/** The request and grants that belong to one device. */
export const ownsServerLoginItem = (deviceId: string) => {
  const request = serverLoginRequestId(deviceId);
  const grants = `${GRANT_PREFIX}${idPart(deviceId)}:`;
  return (id: string) => id === request || id.startsWith(grants);
};

/** A device's standing ask to be signed in to the account's servers. */
export const ServerLoginRequest = Schema.Struct({
  v: Schema.Literal(1),
  deviceId: Schema.String,
  deviceName: Schema.String,
  /** Environments this device already uses; no links are made for them. */
  have: Schema.Array(Schema.String),
  /** Environments that recently failed to pair here; skipped until they are retried. */
  skip: Schema.Array(Schema.String),
  /** Changes only when the device wants fresh links. */
  requestedAt: Schema.String,
});
export type ServerLoginRequest = typeof ServerLoginRequest.Type;

/** A one-time pairing link for one server, answering one request. */
export const ServerLoginGrant = Schema.Struct({
  v: Schema.Literal(1),
  environmentId: Schema.String,
  label: Schema.String,
  pairingUrl: Schema.String,
  expiresAt: Schema.String,
  /** The `requestedAt` of the request this answers. */
  requestedAt: Schema.String,
});
export type ServerLoginGrant = typeof ServerLoginGrant.Type;

export const decodeServerLoginRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServerLoginRequest),
);
export const decodeServerLoginGrant = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServerLoginGrant),
);

const time = (value: string) => {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

/**
 * The servers a signed-in device should make links for: ones the asking device lacks, has not
 * skipped, and has no link for yet for this request. Stale requests get nothing.
 */
export function environmentsToGrant(input: {
  readonly request: ServerLoginRequest;
  readonly eligible: ReadonlyArray<string>;
  /** Grants already in the account for the asking device, by environment id. */
  readonly grants: ReadonlyMap<string, ServerLoginGrant>;
  readonly nowMs: number;
}): string[] {
  const { request } = input;
  if (input.nowMs - time(request.requestedAt) > SERVER_LOGIN_REQUEST_FRESH_MS) return [];
  return input.eligible.filter(
    (environmentId) =>
      !request.have.includes(environmentId) &&
      !request.skip.includes(environmentId) &&
      input.grants.get(environmentId)?.requestedAt !== request.requestedAt,
  );
}

/** What the asking device does with the links it got: use the live ones, drop the rest. */
export function sortServerLoginGrants(input: {
  readonly grants: ReadonlyArray<{ readonly id: string; readonly value: string }>;
  readonly connected: ReadonlySet<string>;
  readonly nowMs: number;
}): {
  readonly redeem: ReadonlyArray<{ readonly id: string; readonly grant: ServerLoginGrant }>;
  readonly discard: ReadonlyArray<string>;
} {
  const redeem: Array<{ id: string; grant: ServerLoginGrant }> = [];
  const discard: string[] = [];
  for (const { id, value } of input.grants) {
    const grant = decodeServerLoginGrant(value);
    if (
      Option.isNone(grant) ||
      input.connected.has(grant.value.environmentId) ||
      time(grant.value.expiresAt) <= input.nowMs
    ) {
      discard.push(id);
    } else {
      redeem.push({ id, grant: grant.value });
    }
  }
  return { redeem, discard };
}

/** Failed servers whose retry time has come drop out of `skip`. */
export function liveSkips(
  failures: Readonly<Record<string, number>>,
  nowMs: number,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(failures).filter(([, at]) => nowMs - at < SERVER_LOGIN_RETRY_MS),
  );
}
