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

/**
 * PutmanCode: iPhone Live Activities, one card per server. The server starts it (push-to-start) and
 * updates it through the token reported by `server.reportLiveActivities`. Its content state is
 * `{ name: LIVE_ACTIVITY_NAME, props }`, `props` being a JSON `RelayAgentActivityAggregateState`.
 */
export const LiveActivityRegistration = Schema.Struct({
  /**
   * iOS 17.2+: the push-to-start token (`Activity.pushToStartToken`), which lets this server start
   * a card while the app is closed. Without it the server only updates cards the phone started.
   */
  startToken: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  /**
   * The link the phone wants on cards this server starts (the activity's `url` attribute). The
   * phone tells which server a card belongs to by this link, and opens it when the card is tapped.
   */
  link: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  /** The phone's name for this server, shown as the card's title. */
  title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(80))),
  /** False when frequent updates are off in iOS Settings, so the server updates less often. */
  frequentUpdates: Schema.optional(Schema.Boolean),
});
export type LiveActivityRegistration = typeof LiveActivityRegistration.Type;

/** The name expo-widgets gives the card's layout; every content state carries it. */
export const LIVE_ACTIVITY_NAME = "AgentActivity";
/** The ActivityKit attributes type a push-to-start names. */
export const LIVE_ACTIVITY_ATTRIBUTES_TYPE = "LiveActivityAttributes";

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
  /**
   * PutmanCode, iPhone only: absent when the phone has Live Activities turned off or predates
   * them, which also ends this server's interest in the phone's cards.
   */
  liveActivities: Schema.optional(LiveActivityRegistration),
});
export type RegisterPushDeviceInput = typeof RegisterPushDeviceInput.Type;

export const RegisterPushDeviceResult = Schema.Struct({
  /** False when this server has no key for the phone's platform yet, so nothing will be delivered. */
  pushAvailable: Schema.Boolean,
  /**
   * PutmanCode: true when this server keeps Live Activities current (it has the Apple push key and
   * the phone sent `liveActivities`). Older servers leave it out; the phone then starts no card
   * for them, since nothing would update it.
   */
  liveActivities: Schema.optional(Schema.Boolean),
});
export type RegisterPushDeviceResult = typeof RegisterPushDeviceResult.Type;

/** One card on the phone that belongs to this server. */
export const ReportedLiveActivity = Schema.Struct({
  /** ActivityKit's id for the card. */
  activityId: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  /** The card's update token; missing until iOS hands it to the app. */
  pushToken: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
});
export type ReportedLiveActivity = typeof ReportedLiveActivity.Type;

/**
 * PutmanCode: every card the phone shows for this server (matched by its link), sent on connect and
 * on any change. It replaces the server's list. An empty list during work means the person removed
 * the card, so the server starts no new one until that work is done.
 */
export const ReportLiveActivitiesInput = Schema.Struct({
  /** The phone's alert token, as sent to `server.registerPushDevice`. */
  deviceToken: TrimmedNonEmptyString,
  activities: Schema.Array(ReportedLiveActivity).check(Schema.isMaxLength(10)),
});
export type ReportLiveActivitiesInput = typeof ReportLiveActivitiesInput.Type;

export const ReportLiveActivitiesResult = Schema.Struct({
  /** False when this server can't update the cards: no Apple push key, or the phone is unknown. */
  liveActivities: Schema.Boolean,
});
export type ReportLiveActivitiesResult = typeof ReportLiveActivitiesResult.Type;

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
 * PutmanCode: a computer's PutmanCode window says whether its owner is at that computer. While one
 * says yes, the server holds back phone alerts.
 */
export const ReportDeskPresenceInput = Schema.Struct({
  /** One id per window, so one window going idle doesn't cancel another that is in use. */
  clientId: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  /**
   * Desktop app: the computer is unlocked and was used in the last few minutes, in any app.
   * Browser: the window is in front and was used in the last few minutes.
   */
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
/** A help request or note on a member's thread; opens the thread like an agent alert. */
export const PUSH_KIND_HELP = "help";
/** The Android notification channel every alert is posted to. */
export const PUSH_ANDROID_CHANNEL_ID = "agent-alerts";
