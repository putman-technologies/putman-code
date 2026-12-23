import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { isBoxPublicKey, openBox, sealToBox } from "./putmanPlusCrypto.ts";

/**
 * PutmanPlus server sign-in: a new phone asks through the `secret` collection; a computer answers
 * with one-time pairing links sealed to the phone's own key. The password opens the account key,
 * so a computer trusts only what it keeps itself (its mode and the phones its user allowed);
 * synced records can only make it stricter.
 */

const REQUEST_PREFIX = "connect-request:";
const GRANT_PREFIX = "connect-grant:";
const DECISION_PREFIX = "connect-decision:";
const PENDING_PREFIX = "connect-pending:";
/** The synced copy of "New phones"; see `nextLocalServerLoginMode`. */
export const SERVER_LOGIN_MODE_ID = "connect-mode";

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

/** A computer's answer to a device: allowed or denied. */
export const serverLoginDecisionId = (deviceId: string) => `${DECISION_PREFIX}${idPart(deviceId)}`;

/** Marks that one computer is showing its user a prompt for this device. */
export const serverLoginPendingId = (deviceId: string, computerId: string) =>
  `${PENDING_PREFIX}${idPart(deviceId)}:${idPart(computerId)}`;

export const isServerLoginRequestId = (id: string) => id.startsWith(REQUEST_PREFIX);
export const isServerLoginDecisionId = (id: string) => id.startsWith(DECISION_PREFIX);

/** Prompt markers one computer wrote, whichever device they are for. */
export const isServerLoginPendingFrom = (computerId: string) => {
  const suffix = `:${idPart(computerId)}`;
  return (id: string) => id.startsWith(PENDING_PREFIX) && id.endsWith(suffix);
};

export type ServerLoginItemKind = "request" | "grant" | "decision" | "pending";

/** Which of one device's sign-in items an id is, or null when it isn't that device's. */
export const serverLoginItemKind = (deviceId: string) => {
  const part = idPart(deviceId);
  const request = `${REQUEST_PREFIX}${part}`;
  const decision = `${DECISION_PREFIX}${part}`;
  const grants = `${GRANT_PREFIX}${part}:`;
  const pending = `${PENDING_PREFIX}${part}:`;
  return (id: string): ServerLoginItemKind | null =>
    id === request
      ? "request"
      : id === decision
        ? "decision"
        : id.startsWith(grants)
          ? "grant"
          : id.startsWith(pending)
            ? "pending"
            : null;
};

/** The request, links, answer and prompt markers that belong to one device. */
export const ownsServerLoginItem = (deviceId: string) => {
  const kind = serverLoginItemKind(deviceId);
  return (id: string) => kind(id) !== null;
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
  /**
   * The device's X25519 public key (base64). Computers seal links to it and remember an allowed
   * device by it. Missing from versions before 2-step sign-in; those devices are never remembered.
   */
  boxKey: Schema.optional(Schema.String),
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

/** A link sealed to the asking device's key; only `label` and `pairingUrl` are inside the box. */
export const SealedServerLoginGrant = Schema.Struct({
  v: Schema.Literal(2),
  environmentId: Schema.String,
  expiresAt: Schema.String,
  requestedAt: Schema.String,
  sealed: Schema.String,
});
export type SealedServerLoginGrant = typeof SealedServerLoginGrant.Type;

const SealedGrantContents = Schema.Struct({ label: Schema.String, pairingUrl: Schema.String });

/** What a computer's user answered for one device. */
export const ServerLoginDecision = Schema.Struct({
  v: Schema.Literal(1),
  decision: Schema.Literals(["allowed", "denied"]),
  deviceId: Schema.String,
  deviceName: Schema.String,
  /** The request answered. A denial covers every later request with the same key. */
  requestedAt: Schema.String,
  /** The key the answer is for; missing for devices that send none. */
  boxKey: Schema.optional(Schema.String),
  /** The computer whose user answered, for display. */
  computer: Schema.String,
  decidedAt: Schema.String,
});
export type ServerLoginDecision = typeof ServerLoginDecision.Type;

/** One computer showing its user the prompt for a request, so the phone can say so. */
export const ServerLoginPending = Schema.Struct({
  v: Schema.Literal(1),
  requestedAt: Schema.String,
  boxKey: Schema.optional(Schema.String),
  computer: Schema.String,
});
export type ServerLoginPending = typeof ServerLoginPending.Type;

export const ServerLoginMode = Schema.Literals(["ask", "automatic"]);
export type ServerLoginMode = typeof ServerLoginMode.Type;

/** The synced record of the last "New phones" change on any computer. */
export const ServerLoginModeRecord = Schema.Struct({
  v: Schema.Literal(1),
  mode: ServerLoginMode,
  changedAt: Schema.Number,
  computer: Schema.String,
});
export type ServerLoginModeRecord = typeof ServerLoginModeRecord.Type;

/** A computer's own "New phones" choice, never synced in: see `nextLocalServerLoginMode`. */
export const LocalServerLoginMode = Schema.Struct({
  mode: ServerLoginMode,
  changedAt: Schema.Number,
  /** The synced record this computer last took "ask" from, so each one applies once. */
  applied: Schema.optional(Schema.String),
});
export type LocalServerLoginMode = typeof LocalServerLoginMode.Type;

export const defaultLocalServerLoginMode: LocalServerLoginMode = { mode: "ask", changedAt: 0 };

/** A phone this computer's user allowed, remembered by its key. */
export const RememberedPhone = Schema.Struct({
  boxKey: Schema.String,
  deviceName: Schema.String,
  allowedAt: Schema.String,
});
export type RememberedPhone = typeof RememberedPhone.Type;
export const RememberedPhones = Schema.Record(Schema.String, RememberedPhone);

export const decodeServerLoginRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServerLoginRequest),
);
const decodeServerLoginGrant = Schema.decodeUnknownOption(Schema.fromJsonString(ServerLoginGrant));
const decodeSealedServerLoginGrant = Schema.decodeUnknownOption(
  Schema.fromJsonString(SealedServerLoginGrant),
);
const decodeSealedGrantContents = Schema.decodeUnknownOption(
  Schema.fromJsonString(SealedGrantContents),
);
export const decodeServerLoginDecision = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServerLoginDecision),
);
export const decodeServerLoginPending = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServerLoginPending),
);
export const decodeServerLoginModeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServerLoginModeRecord),
);

/** Either kind of link, for the parts a computer compares before making another one. */
export function decodeAnyServerLoginGrant(
  value: string,
): Option.Option<{ readonly environmentId: string; readonly requestedAt: string }> {
  const plain = decodeServerLoginGrant(value);
  return Option.isSome(plain) ? plain : decodeSealedServerLoginGrant(value);
}

const grantLabel = (grantId: string) => `secret#${grantId}`;

/**
 * The value a computer writes for one link: sealed to the device when it sent a key, so only that
 * device can use the link, and plain for devices from before keys.
 */
export function serverLoginGrantValue(
  request: ServerLoginRequest,
  grantId: string,
  grant: ServerLoginGrant,
): string {
  if (!request.boxKey) return JSON.stringify(grant);
  const sealed: SealedServerLoginGrant = {
    v: 2,
    environmentId: grant.environmentId,
    expiresAt: grant.expiresAt,
    requestedAt: grant.requestedAt,
    sealed: sealToBox(
      request.boxKey,
      grantLabel(grantId),
      JSON.stringify({ label: grant.label, pairingUrl: grant.pairingUrl }),
    ),
  };
  return JSON.stringify(sealed);
}

/** Reads a link on the device it was made for; sealed links need the device's secret key. */
export function readServerLoginGrant(
  grantId: string,
  value: string,
  boxSecretKey: string | null,
): Option.Option<ServerLoginGrant> {
  const plain = decodeServerLoginGrant(value);
  if (Option.isSome(plain)) return plain;
  const sealed = decodeSealedServerLoginGrant(value);
  if (Option.isNone(sealed) || !boxSecretKey) return Option.none();
  let contents: Option.Option<typeof SealedGrantContents.Type>;
  try {
    contents = decodeSealedGrantContents(
      openBox(boxSecretKey, grantLabel(grantId), sealed.value.sealed),
    );
  } catch {
    return Option.none();
  }
  return Option.map(contents, ({ label, pairingUrl }) => ({
    v: 1 as const,
    environmentId: sealed.value.environmentId,
    label,
    pairingUrl,
    expiresAt: sealed.value.expiresAt,
    requestedAt: sealed.value.requestedAt,
  }));
}

const time = (value: string) => {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

/**
 * The servers a signed-in device should make links for: ones the asking device lacks, has not
 * skipped, and has no link for yet for this request. Stale requests get nothing.
 */
const isFreshServerLoginRequest = (requestedAt: string, nowMs: number) =>
  nowMs - time(requestedAt) <= SERVER_LOGIN_REQUEST_FRESH_MS;

export function environmentsToGrant(input: {
  readonly request: ServerLoginRequest;
  readonly eligible: ReadonlyArray<string>;
  /** Grants already in the account for the asking device, by environment id. */
  readonly grants: ReadonlyMap<string, { readonly requestedAt: string }>;
  readonly nowMs: number;
}): string[] {
  const { request } = input;
  if (!isFreshServerLoginRequest(request.requestedAt, input.nowMs)) return [];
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
  /** This device's box secret key, for links sealed to it. */
  readonly boxSecretKey?: string | null;
}): {
  readonly redeem: ReadonlyArray<{ readonly id: string; readonly grant: ServerLoginGrant }>;
  readonly discard: ReadonlyArray<string>;
} {
  const redeem: Array<{ id: string; grant: ServerLoginGrant }> = [];
  const discard: string[] = [];
  for (const { id, value } of input.grants) {
    const grant = readServerLoginGrant(id, value, input.boxSecretKey ?? null);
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

/** Whether two records are about the same device key; devices from before keys have none. */
const sameServerLoginKey = (a: string | undefined, b: string | undefined) =>
  (a ?? "") === (b ?? "");
const sameKey = sameServerLoginKey;

/** What a computer does with one fresh request it could give servers to. */
export type ServerLoginAction =
  /** Nothing for this computer to give, or the request is stale. */
  | { readonly kind: "none" }
  /** Make links now: "automatic" mode, or this computer's user allowed the device. */
  | {
      readonly kind: "grant";
      readonly environments: ReadonlyArray<string>;
      readonly reason: "automatic" | "allowed";
    }
  /** Show the user the prompt. `keyChanged`: the id of an allowed phone with a different key. */
  | {
      readonly kind: "ask";
      readonly environments: ReadonlyArray<string>;
      readonly keyChanged: boolean;
    }
  /** The device was denied; no prompt, no links. */
  | { readonly kind: "denied" }
  /** Another computer's user answered this request; drop the prompt here. */
  | { readonly kind: "answered" };

/**
 * Decides how a computer treats a request. Only things kept on this computer can lead to links:
 * its mode, the phones its user allowed (matched by key, so a copied device id is not enough), and
 * requests its user allowed just now. A synced decision can only stop a prompt, never grant.
 */
export function serverLoginAction(input: {
  readonly request: ServerLoginRequest;
  /** `environmentsToGrant` for this computer's servers. */
  readonly missing: ReadonlyArray<string>;
  readonly mode: ServerLoginMode;
  /** This computer's remembered approval for the request's device id, if any. */
  readonly remembered: RememberedPhone | undefined;
  /** This computer's user allowed this exact request (used for devices without a key). */
  readonly allowedHere: boolean;
  /** The synced decision for the device, if any. */
  readonly decision: ServerLoginDecision | undefined;
}): ServerLoginAction {
  const { request, missing, remembered, decision } = input;
  // A key nothing can be sealed to is a broken or hostile request; it gets no links.
  if (missing.length === 0 || (request.boxKey !== undefined && !isBoxPublicKey(request.boxKey)))
    return { kind: "none" };
  if (input.mode === "automatic")
    return { kind: "grant", environments: missing, reason: "automatic" };
  const key = request.boxKey;
  if (decision?.decision === "denied" && sameKey(decision.boxKey, key)) return { kind: "denied" };
  if (input.allowedHere || (key !== undefined && remembered?.boxKey === key))
    return { kind: "grant", environments: missing, reason: "allowed" };
  if (
    decision?.decision === "allowed" &&
    sameKey(decision.boxKey, key) &&
    decision.requestedAt === request.requestedAt
  )
    return { kind: "answered" };
  return {
    kind: "ask",
    environments: missing,
    keyChanged: remembered !== undefined && remembered.boxKey !== key,
  };
}

/** The request a prompt shows, as a computer's user saw it. */
export interface ServerLoginPrompt {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly requestedAt: string;
  readonly boxKey: string | undefined;
}

/**
 * What a computer saves when its user answers a prompt, or null when someone already answered
 * it (here or on another computer): the first answer wins. `remember` is the phone to keep as
 * allowed, or null to forget it; devices without a key can't be remembered.
 */
export function answerServerLoginPrompt(input: {
  readonly prompt: ServerLoginPrompt;
  readonly answer: "allow" | "deny";
  /** The synced decision for the device, if any. */
  readonly current: ServerLoginDecision | undefined;
  readonly computer: { readonly id: string; readonly name: string };
  readonly nowIso: string;
}): {
  readonly changes: ReadonlyArray<{ readonly id: string; readonly value: string | null }>;
  readonly remember: RememberedPhone | null;
} | null {
  const { prompt, current } = input;
  if (
    current !== undefined &&
    sameKey(current.boxKey, prompt.boxKey) &&
    (current.decision === "denied" || current.requestedAt === prompt.requestedAt)
  )
    return null;
  const decision: ServerLoginDecision = {
    v: 1,
    decision: input.answer === "allow" ? "allowed" : "denied",
    deviceId: prompt.deviceId,
    deviceName: prompt.deviceName,
    requestedAt: prompt.requestedAt,
    ...(prompt.boxKey ? { boxKey: prompt.boxKey } : {}),
    computer: input.computer.name,
    decidedAt: input.nowIso,
  };
  return {
    changes: [
      { id: serverLoginDecisionId(prompt.deviceId), value: JSON.stringify(decision) },
      { id: serverLoginPendingId(prompt.deviceId, input.computer.id), value: null },
    ],
    remember:
      input.answer === "allow" && prompt.boxKey
        ? { boxKey: prompt.boxKey, deviceName: prompt.deviceName, allowedAt: input.nowIso }
        : null,
  };
}

/**
 * The computer's mode after a synced "New phones" record arrives. A record can switch this
 * computer to "ask", once per record; "automatic" never comes in from sync, since anyone with the
 * password could write it. Choosing "automatic" takes the user's own click on each computer.
 */
export function nextLocalServerLoginMode(
  local: LocalServerLoginMode,
  syncedValue: string | undefined,
  nowMs: number,
): LocalServerLoginMode {
  if (syncedValue === undefined || syncedValue === local.applied) return local;
  const record = decodeServerLoginModeRecord(syncedValue);
  if (Option.isNone(record) || record.value.mode !== "ask") return local;
  return { mode: "ask", changedAt: nowMs, applied: syncedValue };
}

/** What a phone shows about its request. */
export type ServerLoginApproval =
  | { readonly state: "idle" }
  | { readonly state: "waiting"; readonly computers: ReadonlyArray<string> }
  | { readonly state: "denied"; readonly computer: string; readonly decidedAt: string };

/** Reads a phone's own decision and prompt markers into what its screen says. */
export function serverLoginApproval(input: {
  readonly request: ServerLoginRequest | undefined;
  readonly decision: ServerLoginDecision | undefined;
  readonly pending: ReadonlyArray<ServerLoginPending>;
  readonly nowMs: number;
}): ServerLoginApproval {
  const { request, decision } = input;
  if (!request) return { state: "idle" };
  if (decision?.decision === "denied" && sameKey(decision.boxKey, request.boxKey))
    return { state: "denied", computer: decision.computer, decidedAt: decision.decidedAt };
  const computers = input.pending
    .filter(
      (marker) =>
        sameKey(marker.boxKey, request.boxKey) &&
        isFreshServerLoginRequest(marker.requestedAt, input.nowMs),
    )
    .map((marker) => marker.computer);
  return computers.length > 0
    ? { state: "waiting", computers: [...new Set(computers)] }
    : { state: "idle" };
}
