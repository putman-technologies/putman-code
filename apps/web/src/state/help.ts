import { useAtomValue } from "@effect/atom-react";
import { createHelpEnvironmentAtoms, offersHelp } from "@t3tools/client-runtime/state/help";
import {
  type EnvironmentId,
  type HelpEntries,
  type HelpEntry,
  type HelpPerson,
  type HelpThreadState,
  helpThreadState,
} from "@t3tools/contracts";
import { mentionablePeople, type MentionablePerson } from "@t3tools/client-runtime/state/people";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPeopleAtom, useEnvironmentPeople } from "./people";
import { environmentPresentations, environmentSummaries } from "./presentation";

export const helpEnvironment = createHelpEnvironmentAtoms(connectionAtomRuntime);

const NO_HELP_ENTRIES: HelpEntries = { revision: 0, entries: [] };
const NO_PEOPLE: ReadonlyArray<HelpPerson> = [];

/**
 * An environment's help entries, oldest first. Asked only of a server that has help and people:
 * an owner who never added anyone opens no stream.
 */
const environmentHelpAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): HelpEntries => {
    if (!offersHelp(get(environmentPresentations.serverConfigsAtom).get(environmentId))) {
      return NO_HELP_ENTRIES;
    }
    if (get(environmentPeopleAtom(environmentId)) === null) return NO_HELP_ENTRIES;
    const result = get(helpEnvironment.entries({ environmentId, input: {} }));
    return AsyncResult.isSuccess(result) ? result.value : NO_HELP_ENTRIES;
  }).pipe(Atom.withLabel(`help:entries:${environmentId}`)),
);

const NO_HELP: ReadonlyMap<EnvironmentId, ReadonlyArray<HelpEntry>> = new Map();

/** Every connected environment with help entries. Empty, and the same map, while none has any. */
export const helpByEnvironmentAtom = Atom.make((get) => {
  const found = get(environmentSummaries.environmentIdsAtom).flatMap((environmentId) => {
    const { entries } = get(environmentHelpAtom(environmentId));
    return entries.length === 0 ? [] : [[environmentId, entries] as const];
  });
  return found.length === 0 ? NO_HELP : new Map(found);
}).pipe(Atom.withLabel("help:by-environment"));

/** The newest request on a thread and what followed it, or null when none was made. */
export function useThreadHelp(
  environmentId: EnvironmentId,
  threadId: string,
): HelpThreadState | null {
  const { entries } = useAtomValue(environmentHelpAtom(environmentId));
  return helpThreadState(entries, threadId);
}

/** Whether a thread has an open request; a primitive, so only that thread's row re-renders. */
export function useThreadHelpOpen(environmentId: EnvironmentId, threadId: string): boolean {
  return useAtomValue(environmentHelpAtom(environmentId), ({ entries }) => {
    let open = false;
    for (const entry of entries) {
      if (entry.threadId !== threadId) continue;
      if (entry.kind === "request") open = true;
      else if (entry.kind === "solved") open = false;
    }
    return open;
  });
}

/** Who a private thread is shared with by tags, besides its starter. */
export function useThreadSharedWith(
  environmentId: EnvironmentId,
  threadId: string,
): ReadonlyArray<HelpPerson> {
  const { tags } = useAtomValue(environmentHelpAtom(environmentId));
  const shared = (tags ?? []).flatMap((tag) => (tag.threadId === threadId ? [tag.person] : []));
  return shared.length === 0 ? NO_PEOPLE : shared;
}

/** What members call the owner (Settings → Sharing & access), or "" for "the owner". */
export function useOwnerName(environmentId: EnvironmentId): string {
  return useAtomValue(
    environmentPresentations.serverConfigsAtom,
    (configs) => configs.get(environmentId)?.settings.ownerName.trim() ?? "",
  );
}

/** Who the viewer could tag on an environment; empty where threads are not private. */
export function useMentionablePeople(
  environmentId: EnvironmentId,
): ReadonlyArray<MentionablePerson> {
  const people = useEnvironmentPeople(environmentId);
  return mentionablePeople(people, useOwnerName(environmentId), useMessages());
}
