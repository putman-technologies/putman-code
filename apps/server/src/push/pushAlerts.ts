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
const ANDROID_ACCENT_COLOR = "#245db8";

// Waiting alerts stay useful while the agent waits; FCM drops undelivered messages after this.
const ALERT_TTL = "3600s";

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

/** One alert for one thread. The tag makes a newer alert for the same chat replace the older one. */
export function agentAlertMessage(token: string, state: RelayAgentActivityState): FcmMessage {
  return {
    token,
    notification: {
      title: oneLine(state.threadTitle).slice(0, 120),
      body: `${state.headline} · ${oneLine(state.projectTitle)}`.slice(0, 240),
    },
    data: {
      [PUSH_DATA_KIND_KEY]: PUSH_KIND_AGENT_ALERT,
      deepLink: state.deepLink,
      environmentId: state.environmentId,
      threadId: state.threadId,
      phase: state.phase,
    },
    android: {
      priority: "HIGH",
      ttl: ALERT_TTL,
      notification: {
        channel_id: PUSH_ANDROID_CHANNEL_ID,
        tag: `agent-alert:${state.threadId}`,
        color: ANDROID_ACCENT_COLOR,
      },
    },
  };
}

export function testAlertMessage(token: string): FcmMessage {
  return {
    token,
    notification: {
      title: "PutmanCode notifications work",
      body: "You'll get an alert here when a chat finishes or needs you.",
    },
    data: { [PUSH_DATA_KIND_KEY]: PUSH_KIND_TEST },
    android: {
      priority: "HIGH",
      ttl: "300s",
      notification: {
        channel_id: PUSH_ANDROID_CHANNEL_ID,
        tag: "putman-test",
        color: ANDROID_ACCENT_COLOR,
      },
    },
  };
}
