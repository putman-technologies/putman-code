import type { EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import { canActInThread } from "@t3tools/client-runtime/state/people";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";

/** What a thread waits on the viewer for, in the order the inbox names them. */
export type ApprovalsInboxKind = "approval" | "question" | "guest" | "help";

type RequestInput = Pick<
  EnvironmentThreadShell,
  "hasPendingApprovals" | "hasPendingUserInput" | "pendingSubagentRequest"
> & { readonly pendingGuestMessageCount?: number | undefined };

/**
 * The requests a thread holds for the viewer. `helpOpen` is an open help tag, which only the
 * environment's owner answers.
 */
export function threadRequestKinds(thread: RequestInput, helpOpen: boolean): ApprovalsInboxKind[] {
  const kinds: ApprovalsInboxKind[] = [];
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    kinds.push("approval");
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    kinds.push("question");
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) kinds.push("guest");
  if (helpOpen) kinds.push("help");
  return kinds;
}

/** The count a row's badge shows: one per request kind, one per waiting guest message. */
export function threadRequestCount(thread: RequestInput, helpOpen: boolean): number {
  let count = 0;
  for (const kind of threadRequestKinds(thread, helpOpen)) {
    count += kind === "guest" ? (thread.pendingGuestMessageCount ?? 1) : 1;
  }
  return count;
}

/** Help tags ask the owner; a member's own open tag is not waiting on them. */
export function viewerAnswersHelp(people: EnvironmentPeople | null): boolean {
  return people !== null && people.selfPersonId === undefined;
}

/**
 * A thread needs the viewer when it holds a request for them, or when its run finished since
 * they last opened it (the row's unread dot) and it is still on the everyday list: not settled,
 * snoozed or handed to the Factory. Threads the viewer cannot act in never count.
 */
export function threadNeedsViewer(
  thread: EnvironmentThreadShell,
  input: {
    readonly people: EnvironmentPeople | null;
    readonly helpOpen: boolean;
    readonly now: string;
  },
): boolean {
  if (!canActInThread(thread, input.people)) return false;
  if (threadRequestKinds(thread, input.helpOpen).length > 0) return true;
  return (
    hasUnseenCompletion(thread) &&
    thread.settledOverride !== "settled" &&
    thread.factoryAt == null &&
    !effectiveSnoozed(thread, { now: input.now })
  );
}

/**
 * The short form of a machine's name for a row's server chip: a trailing number or short code
 * ("putman-01" is "01", "mac-m4" is "M4"), otherwise the first letter.
 */
export function shortEnvironmentLabel(label: string): string {
  const trimmed = label.trim();
  const segments = trimmed.split(/[\s._-]+/u).filter(Boolean);
  const last = segments.at(-1) ?? "";
  if (segments.length > 1 && last.length <= 3 && /\d/u.test(last)) {
    return last.toLocaleUpperCase();
  }
  const first = Array.from(trimmed)[0] ?? "?";
  return first.toLocaleUpperCase();
}
