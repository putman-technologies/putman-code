import type { EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import type { HelpEntry, PersonId } from "@t3tools/contracts";

/**
 * How the viewer stands to a thread's help: the owner answers, the member who started the thread
 * asks, and anyone else who can see the thread only reads.
 */
export type HelpRole = "owner" | "requester" | "reader";

export function helpRole(
  people: EnvironmentPeople | null,
  threadCreator: PersonId | undefined,
): HelpRole | null {
  // Without people there are no members, so no thread can ask for help.
  if (people === null || threadCreator === undefined) return null;
  if (people.selfPersonId === undefined) return "owner";
  return people.selfPersonId === threadCreator ? "requester" : "reader";
}

/** Who wrote an entry, as the viewer sees it. */
export type HelpAuthor =
  | { readonly kind: "you"; readonly agent: boolean }
  | { readonly kind: "owner"; readonly name: string }
  | { readonly kind: "person"; readonly name: string; readonly agent: boolean };

export function helpAuthor(
  entry: Pick<HelpEntry, "authorPersonId" | "via">,
  people: EnvironmentPeople | null,
  ownerName: string,
): HelpAuthor {
  const agent = entry.via === "agent";
  if (entry.authorPersonId === undefined) {
    return people?.selfPersonId === undefined
      ? { kind: "you", agent: false }
      : { kind: "owner", name: ownerName };
  }
  if (entry.authorPersonId === people?.selfPersonId) return { kind: "you", agent };
  return { kind: "person", name: people?.byId.get(entry.authorPersonId)?.name ?? "", agent };
}

/**
 * Entries the viewer should hear about: for the owner, a member's requests and notes; for a
 * member, the owner's notes and solves on that member's own threads. A thread's member is whoever
 * asked on it, so this needs no thread shells.
 */
export function helpEntriesToAnnounce(
  entries: ReadonlyArray<HelpEntry>,
  isNew: (entry: HelpEntry) => boolean,
  people: EnvironmentPeople | null,
): ReadonlyArray<HelpEntry> {
  if (people === null) return [];
  const self = people.selfPersonId;
  if (self === undefined) {
    // The member's own solve needs nothing from the owner.
    return entries.filter(
      (entry) => isNew(entry) && entry.authorPersonId !== undefined && entry.kind !== "solved",
    );
  }
  const mine = new Set(
    entries.flatMap((entry) =>
      entry.kind === "request" && entry.authorPersonId === self ? [entry.threadId] : [],
    ),
  );
  return entries.filter(
    (entry) => isNew(entry) && entry.authorPersonId === undefined && mine.has(entry.threadId),
  );
}
