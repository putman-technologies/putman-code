import { LIVE_ACTIVITY_ATTRIBUTES_TYPE, LIVE_ACTIVITY_NAME } from "@t3tools/contracts";
import type {
  RelayAgentActivityAggregateRow,
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
} from "@t3tools/contracts/relay";

/**
 * PutmanCode: the iPhone Live Activity card for this server. Every thread state the server
 * publishes is kept here, folded into one summary (the card's props), and turned into the
 * ActivityKit push payloads that start, update and end the card. DirectPush decides when to send.
 */

/** A published thread state and when this server last heard it. */
export interface LiveThreadState {
  readonly state: RelayAgentActivityState;
  readonly receivedAtMs: number;
}

const DEFAULT_LIVE_ACTIVITY_TITLE = "PutmanCode";
/** Banners render five rows; the expanded Dynamic Island shows the top three. */
const MAX_ACTIVITY_ROWS = 5;
const MAX_SUMMARY_TEXT_LENGTH = 120;
const MAX_STATUS_TEXT_LENGTH = 40;
const MAX_DEEP_LINK_LENGTH = 512;
const MIN_FITTED_TEXT_LENGTH = 8;
/** Apple refuses a Live Activity push whose payload is larger than this. */
const MAX_PAYLOAD_BYTES = 4096;

/** A finished chat stays on the card this long, below the ones still working. */
const TERMINAL_ROW_DISPLAY_MS = 15 * 60 * 1000;
// A server that stops hearing about a thread (a crash mid-run) must not keep it "working" forever.
const RUNNING_ROW_TTL_MS = 2 * 60 * 60 * 1000;
const WAITING_ROW_TTL_MS = 24 * 60 * 60 * 1000;
/** The card says it is out of date when no push arrives for this long while agents work. */
const STALE_AFTER_SECONDS = 10 * 60;

function isTerminal(phase: RelayAgentActivityState["phase"]): boolean {
  return phase === "completed" || phase === "failed";
}

function isAttention(phase: RelayAgentActivityState["phase"]): boolean {
  return phase === "waiting_for_approval" || phase === "waiting_for_input";
}

function isWorking(phase: RelayAgentActivityState["phase"]): boolean {
  return phase === "starting" || phase === "running";
}

/** The short status the card shows for a phase, matching the desktop sidebar's words. */
function statusForPhase(phase: RelayAgentActivityState["phase"]): string {
  switch (phase) {
    case "waiting_for_approval":
      return "Approval";
    case "waiting_for_input":
      return "Input";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "starting":
      return "Connecting";
    case "running":
      return "Working";
    case "stale":
      return "Waiting";
  }
}

function phasePriority(phase: RelayAgentActivityState["phase"]): number {
  if (isAttention(phase)) return 0;
  if (phase === "failed") return 1;
  if (isWorking(phase)) return 2;
  return isTerminal(phase) ? 4 : 3;
}

function timeMs(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/** The newer of the state's own time and when it arrived, so a long run's heartbeats keep it. */
function lastHeardMs(entry: LiveThreadState): number {
  const updatedAtMs = timeMs(entry.state.updatedAt);
  return Number.isFinite(updatedAtMs)
    ? Math.max(updatedAtMs, entry.receivedAtMs)
    : entry.receivedAtMs;
}

/** True once a thread state should leave the card: finished long ago, or not heard of in hours. */
export function isExpiredLiveThreadState(entry: LiveThreadState, nowMs: number): boolean {
  const ageMs = nowMs - lastHeardMs(entry);
  if (isTerminal(entry.state.phase)) return ageMs > TERMINAL_ROW_DISPLAY_MS;
  return ageMs > (isWorking(entry.state.phase) ? RUNNING_ROW_TTL_MS : WAITING_ROW_TTL_MS);
}

function truncateText(value: string, maxLength: number): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed
    .slice(0, Math.max(0, maxLength - 1))
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}…`;
}

function sanitizeDeepLink(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "/";
  return trimmed.length <= MAX_DEEP_LINK_LENGTH ? trimmed : "/";
}

function rowFor(state: RelayAgentActivityState): RelayAgentActivityAggregateRow {
  return {
    environmentId: state.environmentId,
    threadId: state.threadId,
    projectTitle: truncateText(state.projectTitle, MAX_SUMMARY_TEXT_LENGTH),
    threadTitle: truncateText(state.threadTitle, MAX_SUMMARY_TEXT_LENGTH),
    modelTitle: truncateText(state.modelTitle, MAX_SUMMARY_TEXT_LENGTH),
    phase: state.phase,
    status: truncateText(statusForPhase(state.phase), MAX_STATUS_TEXT_LENGTH),
    updatedAt: state.updatedAt,
    deepLink: sanitizeDeepLink(state.deepLink),
  };
}

/**
 * The card's props: chats that need the person first, then failures, then working chats, then
 * recently finished ones. Null when there is nothing to show.
 */
export function makeLiveActivityAggregate(input: {
  readonly states: Iterable<LiveThreadState>;
  readonly nowMs: number;
  readonly title?: string | undefined;
}): RelayAgentActivityAggregateState | null {
  const live = [...input.states].filter((entry) => !isExpiredLiveThreadState(entry, input.nowMs));
  if (live.length === 0) return null;
  const active = live.filter((entry) => !isTerminal(entry.state.phase));
  const finished = live
    .filter((entry) => isTerminal(entry.state.phase))
    .toSorted((a, b) => lastHeardMs(b) - lastHeardMs(a));
  // Sorted before the cap, so a failure is never pushed off the card by working chats.
  const shown = live
    .toSorted(
      (a, b) =>
        phasePriority(a.state.phase) - phasePriority(b.state.phase) ||
        lastHeardMs(b) - lastHeardMs(a),
    )
    .slice(0, MAX_ACTIVITY_ROWS);
  const newest = live.reduce((latest, entry) =>
    entry.state.updatedAt.localeCompare(latest.state.updatedAt) > 0 ? entry : latest,
  );
  const subtitle =
    active.length > 0
      ? "Agent work in progress"
      : finished[0]?.state.phase === "failed"
        ? "Agent work failed"
        : "Agent work completed";
  return {
    title: truncateText(input.title ?? DEFAULT_LIVE_ACTIVITY_TITLE, MAX_SUMMARY_TEXT_LENGTH),
    subtitle,
    activeCount: active.length,
    updatedAt: newest.state.updatedAt,
    activities: shown.map((entry) => rowFor(entry.state)),
  };
}

/** The same card with another title, for a phone that calls this server something else. */
export function withLiveActivityTitle(
  aggregate: RelayAgentActivityAggregateState,
  title: string | undefined,
): RelayAgentActivityAggregateState {
  const next = truncateText(title ?? DEFAULT_LIVE_ACTIVITY_TITLE, MAX_SUMMARY_TEXT_LENGTH);
  return next === aggregate.title ? aggregate : { ...aggregate, title: next };
}

/** Equal for two summaries exactly when the card would look the same. */
export function liveActivityContentKey(aggregate: RelayAgentActivityAggregateState): string {
  return JSON.stringify(aggregate);
}

/**
 * Changes worth a high-priority push: a chat starting to need the person, or finishing. Other
 * changes go at low priority, which Apple does not count against the app's hourly budget.
 */
export function liveActivityAttentionKey(aggregate: RelayAgentActivityAggregateState): string {
  return aggregate.activities
    .filter((row) => isAttention(row.phase) || isTerminal(row.phase))
    .map((row) => `${row.threadId}:${row.phase}`)
    .toSorted()
    .join("|");
}

/** Which of this app's cards the Dynamic Island shows when several servers have one. */
function relevanceScore(aggregate: RelayAgentActivityAggregateState): number {
  if (aggregate.activities.some((row) => isAttention(row.phase))) return 100;
  if (aggregate.activities.some((row) => row.phase === "failed")) return 75;
  return aggregate.activeCount > 0 ? 50 : 25;
}

/** True while the card shows working chats, which mark it out of date unless re-sent. */
export function liveActivityGoesStale(aggregate: RelayAgentActivityAggregateState): boolean {
  return aggregate.activities.some((row) => isWorking(row.phase));
}

function staleDateSeconds(
  aggregate: RelayAgentActivityAggregateState,
  nowSeconds: number,
): number | undefined {
  // Working chats are re-sent every few minutes; waiting and finished ones may sit unchanged.
  return liveActivityGoesStale(aggregate) ? nowSeconds + STALE_AFTER_SECONDS : undefined;
}

/** One ActivityKit push, ready for ApnsSender.sendLiveActivity. */
export interface LiveActivityPush {
  readonly event: "start" | "update" | "end";
  readonly priority: 5 | 10;
  /** How long Apple keeps trying to deliver it. */
  readonly ttlSeconds: number;
  readonly payload: { readonly aps: Readonly<Record<string, unknown>> };
}

function contentState(aggregate: RelayAgentActivityAggregateState) {
  return { name: LIVE_ACTIVITY_NAME, props: JSON.stringify(aggregate) };
}

function payloadBytes(push: LiveActivityPush): number {
  return Buffer.byteLength(JSON.stringify(push.payload), "utf8");
}

/** Shortens titles, then drops the lowest rows, until the push fits Apple's 4 KB limit. */
function fitted(
  aggregate: RelayAgentActivityAggregateState,
  build: (aggregate: RelayAgentActivityAggregateState) => LiveActivityPush,
): LiveActivityPush {
  let push = build(aggregate);
  let rows = aggregate.activities.length;
  let maxLength = MAX_SUMMARY_TEXT_LENGTH;
  while (
    payloadBytes(push) > MAX_PAYLOAD_BYTES &&
    (rows > 0 || maxLength > MIN_FITTED_TEXT_LENGTH)
  ) {
    if (maxLength > MIN_FITTED_TEXT_LENGTH) maxLength = Math.floor(maxLength * 0.8);
    else {
      rows -= 1;
      maxLength = MAX_SUMMARY_TEXT_LENGTH;
    }
    push = build({
      ...aggregate,
      title: truncateText(aggregate.title, maxLength),
      activities: aggregate.activities.slice(0, rows).map((row) => ({
        ...row,
        projectTitle: truncateText(row.projectTitle, maxLength),
        threadTitle: truncateText(row.threadTitle, maxLength),
        modelTitle: truncateText(row.modelTitle, maxLength),
      })),
    });
  }
  return push;
}

/** The alert Apple requires on a push-to-start, so a new card never appears unannounced. */
function liveActivityStartAlert(aggregate: RelayAgentActivityAggregateState): {
  readonly title: string;
  readonly body: string;
} {
  const top = aggregate.activities[0];
  const body =
    aggregate.activeCount > 1
      ? `${aggregate.activeCount} agents are working`
      : top === undefined
        ? aggregate.subtitle
        : `${top.status} · ${top.threadTitle}`;
  return {
    title: truncateText(aggregate.title, MAX_SUMMARY_TEXT_LENGTH),
    body: truncateText(body, MAX_SUMMARY_TEXT_LENGTH),
  };
}

/**
 * Starts the card on a phone through its push-to-start token. The phone then gets the card's own
 * update token (`input-push-token`) and reports it. No sound: the card itself is the news.
 */
export function liveActivityStartPush(input: {
  readonly aggregate: RelayAgentActivityAggregateState;
  readonly link: string;
  readonly nowSeconds: number;
}): LiveActivityPush {
  return fitted(input.aggregate, (aggregate) => {
    const staleDate = staleDateSeconds(aggregate, input.nowSeconds);
    return {
      event: "start",
      priority: 10,
      // A start that arrives minutes late describes work that has moved on.
      ttlSeconds: 120,
      payload: {
        aps: {
          timestamp: input.nowSeconds,
          event: "start",
          "content-state": contentState(aggregate),
          "attributes-type": LIVE_ACTIVITY_ATTRIBUTES_TYPE,
          attributes: { url: input.link },
          alert: liveActivityStartAlert(aggregate),
          "input-push-token": 1,
          "relevance-score": relevanceScore(aggregate),
          ...(staleDate === undefined ? {} : { "stale-date": staleDate }),
        },
      },
    };
  });
}

export function liveActivityUpdatePush(input: {
  readonly aggregate: RelayAgentActivityAggregateState;
  readonly nowSeconds: number;
  readonly urgent: boolean;
}): LiveActivityPush {
  return fitted(input.aggregate, (aggregate) => {
    const staleDate = staleDateSeconds(aggregate, input.nowSeconds);
    return {
      event: "update",
      priority: input.urgent ? 10 : 5,
      ttlSeconds: 600,
      payload: {
        aps: {
          timestamp: input.nowSeconds,
          event: "update",
          "content-state": contentState(aggregate),
          "relevance-score": relevanceScore(aggregate),
          ...(staleDate === undefined ? {} : { "stale-date": staleDate }),
        },
      },
    };
  });
}

/** Ends the card; it leaves the Lock Screen shortly after, since it already showed the result. */
export function liveActivityEndPush(input: {
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly nowSeconds: number;
  readonly dismissAfterSeconds: number;
}): LiveActivityPush {
  const build = (aggregate: RelayAgentActivityAggregateState | null): LiveActivityPush => ({
    event: "end",
    priority: 10,
    ttlSeconds: 3600,
    payload: {
      aps: {
        timestamp: input.nowSeconds,
        event: "end",
        ...(aggregate === null ? {} : { "content-state": contentState(aggregate) }),
        "dismissal-date": input.nowSeconds + input.dismissAfterSeconds,
      },
    },
  });
  return input.aggregate === null ? build(null) : fitted(input.aggregate, build);
}
