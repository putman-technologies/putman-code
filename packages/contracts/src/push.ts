import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Phone push notifications sent straight from this server: Android through Firebase Cloud
 * Messaging, iPhone through Apple's push service (APNs). PutmanCode has no hosted relay, so the
 * server itself holds the Firebase and Apple keys and the device tokens of the phones that asked
 * for alerts.
 */
export const PushDevicePlatform = Schema.Literals(["android", "ios"]);
export type PushDevicePlatform = typeof PushDevicePlatform.Type;

/** Which Apple push servers know an iPhone's token: TestFlight and App Store builds use production. */
export const ApnsEnvironment = Schema.Literals(["production", "development"]);
export type ApnsEnvironment = typeof ApnsEnvironment.Type;

/** How to reach one phone. The iPhone-only fields are ignored for Android. */
const PushDeviceTargetFields = {
  platform: PushDevicePlatform,
  /** iPhone only: the app's bundle id, which APNs needs as the topic of every alert. */
  appId: Schema.optional(TrimmedNonEmptyString),
  /** iPhone only: defaults to production. */
  apnsEnvironment: Schema.optional(ApnsEnvironment),
};

export const RegisterPushDeviceInput = Schema.Struct({
  /**
   * The raw device token from expo-notifications `getDevicePushTokenAsync().data`: an FCM
   * registration token on Android, the hex APNs token on iPhone.
   */
  token: TrimmedNonEmptyString,
  ...PushDeviceTargetFields,
  /** A human label such as the phone model, shown in diagnostics. */
  label: Schema.optional(TrimmedNonEmptyString),
  appVersion: Schema.optional(TrimmedNonEmptyString),
});
export type RegisterPushDeviceInput = typeof RegisterPushDeviceInput.Type;

export const RegisterPushDeviceResult = Schema.Struct({
  /** False when this server has no key for the phone's platform yet, so nothing will be delivered. */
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
  /** Used when the server has not stored this token yet; older phones send only the token. */
  platform: Schema.optional(PushDevicePlatform),
  appId: PushDeviceTargetFields.appId,
  apnsEnvironment: PushDeviceTargetFields.apnsEnvironment,
});
export type SendTestPushInput = typeof SendTestPushInput.Type;

export const SendTestPushResult = Schema.Struct({
  sent: Schema.Boolean,
  /** Why nothing was sent, in plain words, when `sent` is false. */
  reason: Schema.optional(Schema.String),
});
export type SendTestPushResult = typeof SendTestPushResult.Type;

/**
 * PutmanCode: a computer's PutmanCode window says whether its owner is using it. While one says
 * yes, the server holds back phone alerts, since the owner sees the chat on that screen.
 */
export const ReportDeskPresenceInput = Schema.Struct({
  /** One id per window, so one window going idle doesn't cancel another that is in use. */
  clientId: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  /** The window is in front and was used in the last few minutes. */
  active: Schema.Boolean,
});
export type ReportDeskPresenceInput = typeof ReportDeskPresenceInput.Type;

export const ReportDeskPresenceResult = Schema.Struct({});
export type ReportDeskPresenceResult = typeof ReportDeskPresenceResult.Type;

export class PushDeviceError extends Schema.TaggedError<PushDeviceError>()("PushDeviceError", {
  message: Schema.String,
}) {}

/**
 * Keys of the FCM `data` map on every alert, which iPhone alerts carry under the payload's `body`
 * (where expo-notifications looks for a remote notification's data). `deepLink` is the in-app path
 * `/threads/<environmentId>/<threadId>` (both URI-encoded), the same path the
 * relay used, so a tap opens that chat.
 */
export const PUSH_DATA_KIND_KEY = "putman_kind";
export const PUSH_KIND_AGENT_ALERT = "agent_alert";
export const PUSH_KIND_TEST = "test";
/** The Android notification channel every alert is posted to. */
export const PUSH_ANDROID_CHANNEL_ID = "agent-alerts";
