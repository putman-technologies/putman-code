import type { LiveActivityRegistration, ReportedLiveActivity } from "@t3tools/contracts";

/**
 * iPhone Live Activities: each server the phone is connected to shows one card for its agents. The
 * server starts it with a push-to-start and keeps it current; the phone hands each server its tokens
 * and says which cards are that server's, which it tells apart by the card's link.
 */

const LINK_PARAM = "liveActivity";
const LINK_PARAM_PATTERN = new RegExp(`[?&]${LINK_PARAM}=([^&#]*)`);
/** The contract's limits for a registration's link and title and for one report. */
const MAX_LINK_LENGTH = 512;
const MAX_TITLE_LENGTH = 80;
export const MAX_REPORTED_LIVE_ACTIVITIES = 10;

/**
 * The link on a server's card, also what the whole card opens. It names the environment in a query
 * on the app's root, so a tap lands on the chat list instead of an unknown route.
 */
export function liveActivityLink(scheme: string, environmentId: string): string {
  return `${scheme}://?${LINK_PARAM}=${encodeURIComponent(environmentId)}`;
}

/** The environment a card belongs to, or null when its link is not a card link. */
export function parseLiveActivityLink(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = LINK_PARAM_PATTERN.exec(url);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]).trim() || null;
  } catch {
    return null;
  }
}

/** The app's own URL scheme: the first one its config lists (putmancode, -preview or -dev). */
export function appLinkScheme(configured: string | ReadonlyArray<string> | undefined): string {
  const first = typeof configured === "string" ? configured : configured?.[0];
  return first?.trim() || "putmancode";
}

/** What this phone sends a server about Live Activities with its push registration. */
export function liveActivityRegistration(input: {
  readonly link: string;
  readonly title: string | null;
  readonly startToken: string | null;
}): LiveActivityRegistration | undefined {
  if (input.link.length > MAX_LINK_LENGTH) return undefined;
  const title = input.title?.trim().slice(0, MAX_TITLE_LENGTH).trim();
  const startToken = input.startToken?.trim();
  return {
    link: input.link,
    ...(title ? { title } : {}),
    ...(startToken ? { startToken } : {}),
  };
}

/** One card on the phone, as read from ActivityKit. */
export interface LiveActivityCard {
  readonly activityId: string;
  /** False when the card's link could not be read (an app binary without that method). */
  readonly linkKnown: boolean;
  /** The environment the card's link names, or null when it names none. */
  readonly environmentId: string | null;
  readonly pushToken: string | null;
}

/** A server that keeps cards current, in the connection session it was registered in. */
export interface LiveActivityServer {
  readonly generation: number;
}

/** What a server was last told: the session, and the cards with their tokens. */
export interface LiveActivityReportMark {
  readonly generation: number;
  readonly key: string;
}

export interface LiveActivityReport<Id extends string> {
  readonly environmentId: Id;
  readonly generation: number;
  readonly key: string;
  readonly activities: ReadonlyArray<ReportedLiveActivity>;
}

function reportedActivities(
  cards: ReadonlyArray<LiveActivityCard>,
  environmentId: string,
): ReportedLiveActivity[] {
  return cards
    .filter((card) => card.environmentId === environmentId)
    .map((card) => ({
      activityId: card.activityId,
      ...(card.pushToken ? { pushToken: card.pushToken } : {}),
    }))
    .sort((a, b) => (a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0))
    .slice(0, MAX_REPORTED_LIVE_ACTIVITIES);
}

/**
 * Which servers to tell about their cards now: each hears once per connection session, and again
 * whenever its cards or their update tokens change. An empty list is sent too, since it tells the
 * server its card is gone.
 */
export function planLiveActivityReports<Id extends string>(input: {
  readonly servers: ReadonlyMap<Id, LiveActivityServer>;
  readonly cards: ReadonlyArray<LiveActivityCard>;
  readonly reported: ReadonlyMap<Id, LiveActivityReportMark>;
}): ReadonlyArray<LiveActivityReport<Id>> {
  return [...input.servers].flatMap(([environmentId, server]) => {
    const activities = reportedActivities(input.cards, environmentId);
    const key = JSON.stringify(activities);
    const mark = input.reported.get(environmentId);
    if (mark?.generation === server.generation && mark.key === key) return [];
    return [{ environmentId, generation: server.generation, key, activities }];
  });
}

/**
 * Cards no saved server owns: started for a server since removed, or by an older build without
 * links. Nothing would ever update or end them, so the phone ends them. Only meaningful once the
 * saved servers have loaded.
 */
export function orphanedLiveActivityCards(input: {
  readonly cards: ReadonlyArray<LiveActivityCard>;
  readonly savedEnvironmentIds: ReadonlySet<string>;
}): ReadonlyArray<LiveActivityCard> {
  return input.cards.filter(
    (card) =>
      card.linkKnown &&
      (card.environmentId === null || !input.savedEnvironmentIds.has(card.environmentId)),
  );
}

/**
 * Whether sending a message should start a card on the phone itself. Only as a fallback for a phone
 * without a push-to-start token: otherwise the server starts the card, and a local one would race
 * it into a duplicate.
 */
export function shouldStartLocalLiveActivity(input: {
  readonly active: boolean;
  readonly startToken: string | null;
  readonly serverKeepsCards: boolean;
  readonly cardEnvironmentIds: ReadonlyArray<string | null>;
  readonly environmentId: string;
}): boolean {
  return (
    input.active &&
    input.startToken === null &&
    input.serverKeepsCards &&
    !input.cardEnvironmentIds.includes(input.environmentId)
  );
}
