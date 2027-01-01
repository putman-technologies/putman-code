import type { EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import type { HelpEntry } from "@t3tools/contracts";

/**
 * Entries the viewer should hear about. Private threads send only what the viewer takes part in,
 * so that is everyone else's requests and notes, and the solve of a request the viewer made. On
 * older servers a member hears only the owner, on threads where the member asked.
 */
export function helpEntriesToAnnounce(
  entries: ReadonlyArray<HelpEntry>,
  isNew: (entry: HelpEntry) => boolean,
  people: EnvironmentPeople | null,
): ReadonlyArray<HelpEntry> {
  if (people === null) return [];
  const self = people.selfPersonId;
  if (people.privateThreads) {
    const asked = new Set(
      entries.flatMap((entry) =>
        entry.kind === "request" && entry.authorPersonId === self ? [entry.threadId] : [],
      ),
    );
    return entries.filter(
      (entry) =>
        isNew(entry) &&
        entry.authorPersonId !== self &&
        (entry.kind !== "solved" || asked.has(entry.threadId)),
    );
  }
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
