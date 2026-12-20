import {
  PUSH_ANDROID_CHANNEL_ID,
  PUSH_DATA_KIND_KEY,
  PUSH_KIND_AGENT_ALERT,
  PUSH_KIND_TEST,
} from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";

/** What the server last saw for a thread, so only real transitions buzz the phone. */
export interface ThreadAlertMemory {
  readonly phase: RelayAgentActivityState["phase"];
  readonly updatedAt: string;
}

export type ThreadAlertKind = "attention" | "terminal";

// An alert for something that happened longer ago than this is a replay, not news.
const ALERT_FRESHNESS_MS = 2 * 60 * 1_000;

/** Matches the Mac app's accent so the small icon tint reads as PutmanCode. */
const ANDROID_ACCENT_COLOR = "#ff5b23";

function isAttentionPhase(phase: string): boolean {
  return phase === "waiting_for_approval" || phase === "waiting_for_input";
}

function isTerminalPhase(phase: string): boolean {
  return phase === "completed" || phase === "failed";
}

function isFresh(updatedAt: string, nowMs: number): boolean {
  const timestamp = Date.parse(updatedAt);
  return Number.isFinite(timestamp) && nowMs - timestamp <= ALERT_FRESHNESS_MS;
}

/**
 * The publisher keeps a wait's time steady across republishes, so a new time means a new wait.
 * Without a baseline (a restart) only fresh news alerts, so old waits are never replayed.
 */
export function decideThreadAlert(input: {
  readonly previous: ThreadAlertMemory | undefined;
  readonly next: RelayAgentActivityState | null;
  readonly nowMs: number;
}): ThreadAlertKind | null {
  const { previous, next, nowMs } = input;
  if (next === null) return null;
  if (isAttentionPhase(next.phase)) {
    if (previous === undefined) return isFresh(next.updatedAt, nowMs) ? "attention" : null;
    const sameWait = previous.phase === next.phase && previous.updatedAt === next.updatedAt;
    return sameWait ? null : "attention";
  }
  if (isTerminalPhase(next.phase)) {
    if (previous !== undefined && isTerminalPhase(previous.phase)) return null;
    return isFresh(next.updatedAt, nowMs) ? "terminal" : null;
  }
  return null;
}

/** The record kept after a publish, or undefined when the thread has no live state. */
export function nextThreadAlertMemory(
  state: RelayAgentActivityState | null,
): ThreadAlertMemory | undefined {
  return state === null ? undefined : { phase: state.phase, updatedAt: state.updatedAt };
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** One alert, before it is shaped for Firebase or Apple. */
export interface PhoneAlert {
  readonly title: string;
  readonly body: string;
  readonly data: Readonly<Record<string, string>>;
  /** A newer alert with the same tag replaces the older one on the phone. */
  readonly tag: string;
  /** How long the push service keeps trying to deliver it. */
  readonly ttlSeconds: number;
}

// Waiting alerts stay useful while the agent waits; undelivered alerts are dropped after this.
const ALERT_TTL_SECONDS = 3600;
const TEST_TTL_SECONDS = 300;

/** One alert for one thread. The tag makes a newer alert for the same chat replace the older one. */
export function agentAlert(state: RelayAgentActivityState): PhoneAlert {
  return {
    title: oneLine(state.threadTitle).slice(0, 120),
    body: `${state.headline} · ${oneLine(state.projectTitle)}`.slice(0, 240),
    data: {
      [PUSH_DATA_KIND_KEY]: PUSH_KIND_AGENT_ALERT,
      deepLink: state.deepLink,
      environmentId: state.environmentId,
      threadId: state.threadId,
      phase: state.phase,
    },
    tag: `agent-alert:${state.threadId}`,
    ttlSeconds: ALERT_TTL_SECONDS,
  };
}

export const testAlert: PhoneAlert = {
  title: "PutmanCode notifications work",
  body: "You'll get an alert here when a chat finishes or needs you.",
  data: { [PUSH_DATA_KIND_KEY]: PUSH_KIND_TEST },
  tag: "putman-test",
  ttlSeconds: TEST_TTL_SECONDS,
};

export interface FcmMessage {
  readonly token: string;
  readonly notification: { readonly title: string; readonly body: string };
  readonly data: Readonly<Record<string, string>>;
  readonly android: {
    readonly priority: "HIGH";
    readonly ttl: string;
    readonly notification: {
      readonly channel_id: string;
      readonly tag: string;
      readonly color: string;
    };
  };
}

export function fcmMessage(token: string, alert: PhoneAlert): FcmMessage {
  return {
    token,
    notification: { title: alert.title, body: alert.body },
    data: alert.data,
    android: {
      priority: "HIGH",
      ttl: `${alert.ttlSeconds}s`,
      notification: {
        channel_id: PUSH_ANDROID_CHANNEL_ID,
        tag: alert.tag,
        color: ANDROID_ACCENT_COLOR,
      },
    },
  };
}

export function agentAlertMessage(token: string, state: RelayAgentActivityState): FcmMessage {
  return fcmMessage(token, agentAlert(state));
}

export function testAlertMessage(token: string): FcmMessage {
  return fcmMessage(token, testAlert);
}

/** APNs caps `apns-collapse-id` at 64 bytes. */
const APNS_COLLAPSE_ID_MAX_BYTES = 64;

export interface ApnsNotification {
  readonly collapseId: string;
  readonly ttlSeconds: number;
  readonly payload: {
    readonly aps: {
      readonly alert: { readonly title: string; readonly body: string };
      readonly sound: "default";
      /** Groups a chat's alerts together in Notification Center. */
      readonly "thread-id": string;
    };
    /** expo-notifications reads a remote notification's data from `body` on iOS. */
    readonly body: Readonly<Record<string, string>>;
  };
}

function truncateUtf8(value: string, maxBytes: number): string {
  let result = value;
  while (Buffer.byteLength(result, "utf8") > maxBytes) result = result.slice(0, -1);
  return result;
}

export function apnsNotification(alert: PhoneAlert): ApnsNotification {
  return {
    collapseId: truncateUtf8(alert.tag, APNS_COLLAPSE_ID_MAX_BYTES),
    ttlSeconds: alert.ttlSeconds,
    payload: {
      aps: {
        alert: { title: alert.title, body: alert.body },
        sound: "default",
        "thread-id": alert.data.threadId ?? alert.tag,
      },
      body: alert.data,
    },
  };
}
