import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Phone push notifications sent straight from this server through Firebase Cloud Messaging.
 * PutmanCode has no hosted relay, so the server itself holds the Firebase credentials and the
 * device tokens of the phones that asked for alerts.
 */
export const PushDevicePlatform = Schema.Literals(["android"]);
export type PushDevicePlatform = typeof PushDevicePlatform.Type;

export const RegisterPushDeviceInput = Schema.Struct({
  /** The raw FCM registration token (expo-notifications `getDevicePushTokenAsync().data`). */
  token: TrimmedNonEmptyString,
  platform: PushDevicePlatform,
  /** A human label such as the phone model, shown in diagnostics. */
  label: Schema.optional(TrimmedNonEmptyString),
  appVersion: Schema.optional(TrimmedNonEmptyString),
});
export type RegisterPushDeviceInput = typeof RegisterPushDeviceInput.Type;

export const RegisterPushDeviceResult = Schema.Struct({
  /** False when this server has no Firebase credentials yet, so nothing will be delivered. */
  pushAvailable: Schema.Boolean,
});
export type RegisterPushDeviceResult = typeof RegisterPushDeviceResult.Type;

export const UnregisterPushDeviceInput = Schema.Struct({
  token: TrimmedNonEmptyString,
});
export type UnregisterPushDeviceInput = typeof UnregisterPushDeviceInput.Type;

export const UnregisterPushDeviceResult = Schema.Struct({});
export type UnregisterPushDeviceResult = typeof UnregisterPushDeviceResult.Type;

export const SendTestPushInput = Schema.Struct({
  token: TrimmedNonEmptyString,
});
export type SendTestPushInput = typeof SendTestPushInput.Type;

export const SendTestPushResult = Schema.Struct({
  sent: Schema.Boolean,
  /** Why nothing was sent, in plain words, when `sent` is false. */
  reason: Schema.optional(Schema.String),
});
export type SendTestPushResult = typeof SendTestPushResult.Type;

export class PushDeviceError extends Schema.TaggedError<PushDeviceError>()("PushDeviceError", {
  message: Schema.String,
}) {}

/**
 * Keys of the FCM `data` map on every alert. `deepLink` is the in-app path
 * `/threads/<environmentId>/<threadId>` (both URI-encoded), the same path the
 * relay used, so a tap opens that chat.
 */
export const PUSH_DATA_KIND_KEY = "putman_kind";
export const PUSH_KIND_AGENT_ALERT = "agent_alert";
export const PUSH_KIND_TEST = "test";
/** The Android notification channel every alert is posted to. */
export const PUSH_ANDROID_CHANNEL_ID = "agent-alerts";
