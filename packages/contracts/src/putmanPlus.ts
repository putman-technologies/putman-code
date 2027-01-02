import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";
import { AssistantHost } from "./personalAssistant.ts";

const PUTMAN_PLUS_MAX_VALUE_LENGTH = 64 * 1024;
export const PUTMAN_PLUS_MAX_PUSH_CHANGES = 50;
export const PUTMAN_PLUS_MAX_PULL_ITEMS = 200;
// DynamoDB caps a transaction at 4 MB; keys and attribute names add under 1 KB per change.
export const PUTMAN_PLUS_MAX_PUSH_BYTES = 3_500_000;
// Lambda takes and returns at most 6 MB, and a function URL carries the HTTP body inside its event
// as a JSON string, escaped a second time. Both budgets leave room for the event's other fields.
export const PUTMAN_PLUS_MAX_PUSH_WIRE_BYTES = 5_000_000;
export const PUTMAN_PLUS_MAX_SUPERSEDED_WIRE_BYTES = 4_500_000;

/** `secret` and `chat` values are ciphertext under the account key; the cloud never sees them. */
export const PutmanPlusCollection = Schema.Literals([
  "setting",
  "keybinding",
  "theme",
  "environment",
  "project",
  "secret",
  "chat",
]);
export type PutmanPlusCollection = typeof PutmanPlusCollection.Type;

export const PutmanPlusItemId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._:@/+=-]{1,200}$/),
);
export const PutmanPlusDeviceId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{8,64}$/));
const Base64 = (max: number) =>
  Schema.String.check(Schema.isMaxLength(max), Schema.isPattern(/^[A-Za-z0-9+/_=-]*$/));

const isHighSurrogate = (code: number) => code >= 0xd800 && code < 0xdc00;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code < 0xe000;

// A value is JSON text, which JSON.stringify writes with unpaired surrogates as \u escapes.
// Only a client that skips that encoding sends one raw, and DynamoDB would reject it.
const isWellFormed = (value: string) => {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (isHighSurrogate(code) && isLowSurrogate(value.charCodeAt(index + 1))) index++;
    else if (isHighSurrogate(code) || isLowSurrogate(code)) return false;
  }
  return true;
};

/** A `null` value is a deletion tombstone, kept so other devices learn about it. */
export const PutmanPlusChange = Schema.Struct({
  collection: PutmanPlusCollection,
  id: PutmanPlusItemId,
  value: Schema.NullOr(
    Schema.String.check(
      Schema.isMaxLength(PUTMAN_PLUS_MAX_VALUE_LENGTH),
      Schema.makeFilter(isWellFormed),
    ),
  ),
  changedAt: NonNegativeInt,
});
export type PutmanPlusChange = typeof PutmanPlusChange.Type;

export const PutmanPlusItem = Schema.Struct({
  ...PutmanPlusChange.fields,
  seq: NonNegativeInt,
  deviceId: PutmanPlusDeviceId,
});
export type PutmanPlusItem = typeof PutmanPlusItem.Type;

export const PutmanPlusPushRequest = Schema.Struct({
  deviceId: PutmanPlusDeviceId,
  changes: Schema.Array(PutmanPlusChange).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(PUTMAN_PLUS_MAX_PUSH_CHANGES),
  ),
});
export type PutmanPlusPushRequest = typeof PutmanPlusPushRequest.Type;

/** UTF-8 size of `value` once it is a JSON body carried as a string in a Lambda event. */
export const putmanPlusWireBytes = (value: unknown) =>
  putmanPlusValueBytes(JSON.stringify(JSON.stringify(value)));

/** UTF-8 size of a change's value, which is what counts toward the push limit. */
export function putmanPlusValueBytes(value: string | null) {
  if (value === null) return 0;
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (isHighSurrogate(code) && isLowSurrogate(value.charCodeAt(index + 1))) {
      bytes += 4;
      index++;
    }
    // Includes an unpaired surrogate, which UTF-8 encoders replace with a three-byte U+FFFD.
    else bytes += 3;
  }
  return bytes;
}

/**
 * `superseded` holds the newer cloud copy of each change that lost last-writer-wins. Copies that
 * would push the reply over Lambda's response limit are listed in `deferred` instead; the device
 * keeps those edits pending and pushes them again to get their cloud copies.
 */
export const PutmanPlusPushResponse = Schema.Struct({
  seq: NonNegativeInt,
  superseded: Schema.Array(PutmanPlusItem),
  deferred: Schema.Array(Schema.Struct({ collection: PutmanPlusCollection, id: PutmanPlusItemId })),
});
export type PutmanPlusPushResponse = typeof PutmanPlusPushResponse.Type;

export const PutmanPlusPullResponse = Schema.Struct({
  items: Schema.Array(PutmanPlusItem),
  seq: NonNegativeInt,
  more: Schema.Boolean,
});
export type PutmanPlusPullResponse = typeof PutmanPlusPullResponse.Type;

/** The account key, wrapped once by a password-derived key and once by the recovery key. */
export const PutmanPlusKeyEnvelope = Schema.Struct({
  version: Schema.Literal(1),
  kdf: Schema.Struct({
    name: Schema.Literal("scrypt"),
    logN: Schema.Int.check(Schema.isBetween({ minimum: 15, maximum: 20 })),
    r: Schema.Int.check(Schema.isBetween({ minimum: 8, maximum: 16 })),
    p: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
    salt: Base64(64),
  }),
  byPassword: Base64(256),
  byRecoveryKey: Base64(256),
  /** An HMAC of the account key, so a device can tell when another device replaced the key. */
  keyCheck: Base64(64),
});
export type PutmanPlusKeyEnvelope = typeof PutmanPlusKeyEnvelope.Type;

export const PutmanPlusKeysResponse = Schema.Struct({
  envelope: Schema.NullOr(PutmanPlusKeyEnvelope),
  revision: NonNegativeInt,
});
export type PutmanPlusKeysResponse = typeof PutmanPlusKeysResponse.Type;

/** `revision` is the one the client read; a stale revision is rejected with 409. */
export const PutmanPlusPutKeysRequest = Schema.Struct({
  envelope: PutmanPlusKeyEnvelope,
  revision: NonNegativeInt,
});
export type PutmanPlusPutKeysRequest = typeof PutmanPlusPutKeysRequest.Type;

export const PutmanPlusPlatform = Schema.Literals(["desktop", "web", "ios", "android"]);
export type PutmanPlusPlatform = typeof PutmanPlusPlatform.Type;

export const PutmanPlusDeviceRegistration = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  platform: PutmanPlusPlatform,
});
export type PutmanPlusDeviceRegistration = typeof PutmanPlusDeviceRegistration.Type;

export const PutmanPlusDevice = Schema.Struct({
  ...PutmanPlusDeviceRegistration.fields,
  id: PutmanPlusDeviceId,
  lastSeenAt: NonNegativeInt,
});
export type PutmanPlusDevice = typeof PutmanPlusDevice.Type;

export const PutmanPlusDevicesResponse = Schema.Struct({
  devices: Schema.Array(PutmanPlusDevice),
});
export type PutmanPlusDevicesResponse = typeof PutmanPlusDevicesResponse.Type;

export const STOKE_PLUS_PASS_ISSUER = "https://putmantech.com/stoke";
export const STOKE_PLUS_PASS_AUDIENCE = "stoke-server";
export const STOKE_PLUS_PASS_TYP = "stoke-plus-pass+jwt";
/** A signed token; far longer than one ever is. */
export const StokePlusPass = Schema.String.check(Schema.isMaxLength(2048));

/**
 * `included`: free for this account, because it predates billing or billing is off. `pastDue`
 * keeps the plan while Stripe retries the card. `pass` is set when the request named a server and
 * the account has the plan.
 */
export const StokePlusPlan = Schema.Struct({
  status: Schema.Literals(["included", "active", "pastDue", "none"]),
  /** When a canceled subscription stops, in epoch milliseconds. */
  endsAt: Schema.NullOr(Schema.Number),
  pass: Schema.NullOr(StokePlusPass),
});
export type StokePlusPlan = typeof StokePlusPlan.Type;

/** Sent over the WebSocket after another device's push commits. */
export const PutmanPlusNotice = Schema.Struct({
  type: Schema.Literal("changed"),
  seq: NonNegativeInt,
});
export type PutmanPlusNotice = typeof PutmanPlusNotice.Type;

/** A saved server address. Never a credential: each device pairs or brings its own SSH key. */
export const PutmanPlusServer = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ssh"),
    alias: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/)),
    hostname: Schema.String.check(
      Schema.isMaxLength(253),
      Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/),
    ),
    username: Schema.NullOr(
      Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/)),
    ),
    port: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  }),
  Schema.Struct({
    kind: Schema.Literal("https"),
    url: Schema.String.check(
      Schema.isMaxLength(400),
      Schema.isPattern(/^https:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?\/?$/),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("assistant"), host: AssistantHost }),
]);
export type PutmanPlusServer = typeof PutmanPlusServer.Type;

/** A project with a git remote, so another device can offer to clone it. */
export const PutmanPlusProject = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  remoteUrl: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
});
export type PutmanPlusProject = typeof PutmanPlusProject.Type;

/** Desktop keeps the signed-in session encrypted with the OS keychain via the main process. */
export const PutmanPlusSessionAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read") }),
  Schema.Struct({
    kind: Schema.Literal("write"),
    session: Schema.String.check(Schema.isMaxLength(16 * 1024)),
  }),
  Schema.Struct({ kind: Schema.Literal("clear") }),
]);
export type PutmanPlusSessionAction = typeof PutmanPlusSessionAction.Type;
export const PutmanPlusSessionResult = Schema.Struct({ session: Schema.NullOr(Schema.String) });
export type PutmanPlusSessionResult = typeof PutmanPlusSessionResult.Type;

/** Public identifiers of the production PutmanPlus deployment; none of these are secrets. */
export interface PutmanPlusCloudConfig {
  readonly region: string;
  readonly userPoolId: string;
  readonly clientId: string;
  readonly apiUrl: string;
  readonly socketUrl: string;
}
