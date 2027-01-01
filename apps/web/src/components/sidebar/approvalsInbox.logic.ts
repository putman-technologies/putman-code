import { canActInThread, type EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

/** What a thread waits on the viewer for, in the order the inbox names them. */
export type ApprovalsInboxKind = "approval" | "question" | "guest" | "help";

type RequestInput = Pick<
  EnvironmentThreadShell,
  "hasPendingApprovals" | "hasPendingUserInput" | "pendingSubagentRequest"
> & { readonly pendingGuestMessageCount?: number | undefined };

/**
 * The requests a thread holds for the viewer. `helpOpen` is an open help tag the viewer answers.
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

/** A help tag waits on whoever it was shared with, not on the person who asked. */
export function viewerAnswersHelp(
  people: EnvironmentPeople | null,
  thread: Pick<EnvironmentThreadShell, "createdByPersonId">,
): boolean {
  if (people === null) return false;
  return people.privateThreads
    ? !canActInThread(thread, people)
    : people.selfPersonId === undefined;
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
