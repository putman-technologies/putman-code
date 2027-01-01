import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PersonId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

/**
 * Help requests and tags: a thread's starter, or a member's agent, asks people for help on it. That
 * tags them, which shares the private thread until its starter untags them. They leave notes, which
 * no agent reads. A request is open until a later `solved` entry.
 */
export const HELP_BODY_MAX_LENGTH = 2000;
export const HelpBody = TrimmedNonEmptyString.check(Schema.isMaxLength(HELP_BODY_MAX_LENGTH));
export type HelpBody = typeof HelpBody.Type;

/** Shown to members in place of "the owner" once set (Settings → Sharing & access). */
export const OWNER_NAME_MAX_LENGTH = 40;
export const OwnerName = TrimmedString.check(Schema.isMaxLength(OWNER_NAME_MAX_LENGTH));

export const HelpEntryKind = Schema.Literals(["request", "note", "solved"]);
export type HelpEntryKind = typeof HelpEntryKind.Type;

/** Who wrote it: the person, or an agent in their thread. */
export const HelpEntryVia = Schema.Literals(["person", "agent"]);
export type HelpEntryVia = typeof HelpEntryVia.Type;

export const HelpEntry = Schema.Struct({
  entryId: TrimmedNonEmptyString,
  threadId: ThreadId,
  projectId: ProjectId,
  kind: HelpEntryKind,
  /** Absent: the owner. */
  authorPersonId: Schema.optionalKey(PersonId),
  via: HelpEntryVia,
  /** Empty for `solved`. */
  body: Schema.String,
  createdAt: IsoDateTime,
});
export type HelpEntry = typeof HelpEntry.Type;

/** Null: the owner. */
export const HelpPerson = Schema.NullOr(PersonId);
export type HelpPerson = typeof HelpPerson.Type;

/** Someone a thread is shared with. Subagents' threads are covered by the tag of the top one. */
export const HelpTag = Schema.Struct({ threadId: ThreadId, person: HelpPerson });
export type HelpTag = typeof HelpTag.Type;

/** Every entry the session may see, sent again on each change. */
export const HelpEntries = Schema.Struct({
  revision: NonNegativeInt,
  entries: Schema.Array(HelpEntry),
  /** Absent on servers without private threads. */
  tags: Schema.optionalKey(Schema.Array(HelpTag)),
});
export type HelpEntries = typeof HelpEntries.Type;

export const HelpPost = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("request"),
    threadId: ThreadId,
    body: HelpBody,
    /**
     * Who to tag. With a request already open this adds a note and the tags instead of failing.
     * Absent: the owner, as before tags.
     */
    to: Schema.optionalKey(Schema.Array(HelpPerson)),
  }),
  Schema.Struct({ kind: Schema.Literal("note"), threadId: ThreadId, body: HelpBody }),
  Schema.Struct({ kind: Schema.Literal("solved"), threadId: ThreadId }),
]);
export type HelpPost = typeof HelpPost.Type;

export const HelpUntag = HelpTag;
export type HelpUntag = typeof HelpUntag.Type;

export class HelpError extends Schema.TaggedError<HelpError>()("HelpError", {
  reason: Schema.Literals([
    "unknown_thread",
    "owner_thread",
    "not_a_party",
    "not_shared",
    "already_open",
    "not_open",
    "unavailable",
  ]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unknown_thread":
        return "That thread is not on this environment, or was deleted.";
      case "owner_thread":
        return "This is the owner's own thread, so there is no one to ask.";
      case "not_a_party":
        return "Only the person who started this thread and the people tagged in it can do this.";
      case "not_shared":
        return "That person is not on this environment, or this project is not shared with them.";
      case "already_open":
        return "Help was already asked for on this thread. Add a note instead.";
      case "not_open":
        return "No help request is open on this thread.";
      case "unavailable":
        return "Help requests could not be read or saved.";
    }
  }
}

/** The newest request on a thread and what followed it, or null when none was ever made. */
export interface HelpThreadState {
  readonly open: boolean;
  readonly request: HelpEntry;
  /** Notes after the request, oldest first. */
  readonly notes: ReadonlyArray<HelpEntry>;
  readonly solved: HelpEntry | null;
  /** How many requests came before this one on the thread. */
  readonly earlier: number;
}

/** Entries are expected oldest first, as the server sends them. */
export function helpThreadState(
  entries: ReadonlyArray<HelpEntry>,
  threadId: string,
): HelpThreadState | null {
  let state: HelpThreadState | null = null;
  let requests = 0;
  for (const entry of entries) {
    if (entry.threadId !== threadId) continue;
    if (entry.kind === "request") {
      state = { open: true, request: entry, notes: [], solved: null, earlier: requests };
      requests += 1;
      continue;
    }
    const current: HelpThreadState | null = state;
    if (current === null) continue;
    if (entry.kind === "note") {
      state = { ...current, notes: [...current.notes, entry] };
    } else if (current.open) {
      state = { ...current, open: false, solved: entry };
    }
  }
  return state;
}

/** Threads with an open request, newest request first. */
export function openHelpRequests(entries: ReadonlyArray<HelpEntry>): ReadonlyArray<HelpEntry> {
  const open = new Map<string, HelpEntry>();
  for (const entry of entries) {
    if (entry.kind === "request") open.set(entry.threadId, entry);
    else if (entry.kind === "solved") open.delete(entry.threadId);
  }
  return [...open.values()].reverse();
}
