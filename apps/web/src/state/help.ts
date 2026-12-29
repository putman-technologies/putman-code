import { useAtomValue } from "@effect/atom-react";
import { createHelpEnvironmentAtoms, offersHelp } from "@t3tools/client-runtime/state/help";
import {
  type EnvironmentId,
  type HelpEntry,
  type HelpThreadState,
  helpThreadState,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPeopleAtom } from "./people";
import { environmentPresentations, environmentSummaries } from "./presentation";

export const helpEnvironment = createHelpEnvironmentAtoms(connectionAtomRuntime);

const NO_ENTRIES: ReadonlyArray<HelpEntry> = [];

/**
 * An environment's help entries, oldest first. Asked only of a server that has help and people:
 * an owner who never added anyone opens no stream.
 */
const environmentHelpAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<HelpEntry> => {
    if (!offersHelp(get(environmentPresentations.serverConfigsAtom).get(environmentId))) {
      return NO_ENTRIES;
    }
    if (get(environmentPeopleAtom(environmentId)) === null) return NO_ENTRIES;
    const result = get(helpEnvironment.entries({ environmentId, input: {} }));
    return AsyncResult.isSuccess(result) ? result.value.entries : NO_ENTRIES;
  }).pipe(Atom.withLabel(`help:entries:${environmentId}`)),
);

const NO_HELP: ReadonlyMap<EnvironmentId, ReadonlyArray<HelpEntry>> = new Map();

/** Every connected environment with help entries. Empty, and the same map, while none has any. */
export const helpByEnvironmentAtom = Atom.make((get) => {
  const found = get(environmentSummaries.environmentIdsAtom).flatMap((environmentId) => {
    const entries = get(environmentHelpAtom(environmentId));
    return entries.length === 0 ? [] : [[environmentId, entries] as const];
  });
  return found.length === 0 ? NO_HELP : new Map(found);
}).pipe(Atom.withLabel("help:by-environment"));

/** The newest request on a thread and what followed it, or null when none was made. */
export function useThreadHelp(
  environmentId: EnvironmentId,
  threadId: string,
): HelpThreadState | null {
  const entries = useAtomValue(environmentHelpAtom(environmentId));
  return helpThreadState(entries, threadId);
}

/** Whether a thread has an open request; a primitive, so only that thread's row re-renders. */
export function useThreadHelpOpen(environmentId: EnvironmentId, threadId: string): boolean {
  return useAtomValue(environmentHelpAtom(environmentId), (entries) => {
    let open = false;
    for (const entry of entries) {
      if (entry.threadId !== threadId) continue;
      if (entry.kind === "request") open = true;
      else if (entry.kind === "solved") open = false;
    }
    return open;
  });
}

/** What members call the owner (Settings → Sharing & access), or "" for "the owner". */
export function useOwnerName(environmentId: EnvironmentId): string {
  return useAtomValue(
    environmentPresentations.serverConfigsAtom,
    (configs) => configs.get(environmentId)?.settings.ownerName.trim() ?? "",
  );
}
