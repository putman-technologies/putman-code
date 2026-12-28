import type {
  MessageId,
  OrchestrationV2TurnItem,
  PreviewSessionSnapshot,
  RunId,
} from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

import type { TimelineEntry } from "../../session-logic";

/** What a preview call opened: a web address, or a dev server's port in the environment. */
export type TimelinePreviewTarget =
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "port"; readonly port: number };

export interface TimelinePreviewCardInfo {
  readonly target: TimelinePreviewTarget;
  /** The tab the call named; absent when the agent let the preview pick its tab. */
  readonly tabId: string | null;
  /** True when the run navigated a tab it had open, rather than opening one. */
  readonly refreshed: boolean;
}

const PREVIEW_TOOLS = new Set(["preview_open", "preview_navigate"]);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function webUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * The page a successful `preview_open` or `preview_navigate` call opened, read from its input,
 * since the wire drops the tool's output.
 */
export function previewCardOfToolItem(
  item: OrchestrationV2TurnItem | undefined,
): TimelinePreviewCardInfo | null {
  if (item?.type !== "dynamic_tool") return null;
  const toolId = resolveT3McpToolId(item.toolName);
  if (toolId === null || !PREVIEW_TOOLS.has(toolId)) return null;
  if (item.status === "failed" || item.status === "cancelled" || item.status === "interrupted") {
    return null;
  }
  const input = isRecord(item.input) ? item.input : undefined;
  const args = isRecord(input?.args) ? input.args : input;
  if (args === undefined) return null;
  const tabId = typeof args.tabId === "string" && args.tabId.trim() ? args.tabId.trim() : null;
  const refreshed = toolId === "preview_navigate";
  const url = webUrl(args.url);
  if (url !== null) return { target: { kind: "url", url }, tabId, refreshed };
  const target = isRecord(args.target) ? args.target : undefined;
  const port = target?.port;
  if (
    target?.kind === "environment-port" &&
    typeof port === "number" &&
    Number.isInteger(port) &&
    port > 0 &&
    port <= 65_535
  ) {
    return { target: { kind: "port", port }, tabId, refreshed };
  }
  return null;
}

/**
 * The preview each run last opened, keyed by the run's last assistant message, under which the
 * card shows. A run that opened none, or wrote no message, has no card.
 */
export function deriveTimelinePreviewCards(
  entries: ReadonlyArray<TimelineEntry>,
): ReadonlyMap<MessageId, TimelinePreviewCardInfo> {
  const previewByRun = new Map<RunId, TimelinePreviewCardInfo>();
  const lastMessageByRun = new Map<RunId, MessageId>();
  for (const entry of entries) {
    if (entry.kind === "work") {
      const runId = entry.entry.runId;
      if (!runId) continue;
      const card = previewCardOfToolItem(
        entry.entry.projectedItem?.item ?? entry.entry.structuredPayload,
      );
      if (card !== null) previewByRun.set(runId, card);
    } else if (entry.kind === "message") {
      const { message } = entry;
      if (message.role === "assistant" && message.runId) {
        lastMessageByRun.set(message.runId, message.id);
      }
    }
  }
  const cards = new Map<MessageId, TimelinePreviewCardInfo>();
  for (const [runId, card] of previewByRun) {
    const messageId = lastMessageByRun.get(runId);
    if (messageId !== undefined) cards.set(messageId, card);
  }
  return cards;
}

function navUrl(session: Pick<PreviewSessionSnapshot, "navStatus">): string | null {
  return session.navStatus._tag === "Idle" ? null : session.navStatus.url;
}

function portOf(url: string): number | null {
  try {
    const parsed = new URL(url);
    if (parsed.port) return Number(parsed.port);
    return parsed.protocol === "https:" ? 443 : parsed.protocol === "http:" ? 80 : null;
  } catch {
    return null;
  }
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The open preview tab showing the card's page: the tab the call named, else one at the same
 * address, else one on the same origin or port. None once the tab is closed.
 */
export function matchPreviewSession<
  Session extends Pick<PreviewSessionSnapshot, "tabId" | "navStatus">,
>(card: TimelinePreviewCardInfo, sessions: ReadonlyArray<Session>): Session | null {
  if (card.tabId !== null) {
    const named = sessions.find((session) => session.tabId === card.tabId);
    if (named) return named;
  }
  const { target } = card;
  if (target.kind === "url") {
    const exact = sessions.find((session) => navUrl(session) === target.url);
    if (exact) return exact;
    const origin = originOf(target.url);
    return (
      sessions.find((session) => {
        const url = navUrl(session);
        return url !== null && origin !== null && originOf(url) === origin;
      }) ?? null
    );
  }
  return (
    sessions.find((session) => {
      const url = navUrl(session);
      return url !== null && portOf(url) === target.port;
    }) ?? null
  );
}

/** The address the card shows: the live tab's, else what the agent asked for. */
export function previewCardAddress(
  card: TimelinePreviewCardInfo,
  session: Pick<PreviewSessionSnapshot, "navStatus"> | null,
): string {
  const live = session ? navUrl(session) : null;
  if (live !== null) return live;
  return card.target.kind === "url" ? card.target.url : `localhost:${card.target.port}`;
}
