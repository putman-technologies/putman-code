import { useAtomValue } from "@effect/atom-react";
import {
  createHelpEnvironmentAtoms,
  isSharedWithViewer,
  offersHelp,
} from "@t3tools/client-runtime/state/help";
import { mentionablePeople, type MentionablePerson } from "@t3tools/client-runtime/state/people";
import {
  type EnvironmentId,
  type HelpEntries,
  helpThreadState,
  type PersonId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "../i18n/messages.ts";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentPeopleAtom, useEnvironmentPeople } from "./people.ts";
import { serverEnvironment } from "./server.ts";
import { environmentServerConfigsAtom } from "./threadList.ts";

export const helpEnvironment = createHelpEnvironmentAtoms(connectionAtomRuntime);

const NO_HELP_ENTRIES: HelpEntries = { revision: 0, entries: [] };

/** Asked only of a server that has help and people: a lone owner opens no stream. */
const environmentHelpAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): HelpEntries => {
    if (!offersHelp(get(serverEnvironment.configValueAtom(environmentId)))) return NO_HELP_ENTRIES;
    if (get(environmentPeopleAtom(environmentId)) === null) return NO_HELP_ENTRIES;
    return AsyncResult.getOrElse(
      get(helpEnvironment.entries({ environmentId, input: {} })),
      () => NO_HELP_ENTRIES,
    );
  }).pipe(Atom.withLabel(`nitro:help:entries:${environmentId}`)),
);

/** A thread's newest request with its notes, and who tags shared the thread with. */
export function useThreadHelp(environmentId: EnvironmentId, threadId: string) {
  const { entries, tags } = useAtomValue(environmentHelpAtom(environmentId));
  return {
    help: helpThreadState(entries, threadId),
    sharedWith: (tags ?? []).flatMap((tag) => (tag.threadId === threadId ? [tag.person] : [])),
  };
}

/** What members call the owner, or "" when the owner set no name. */
export function useOwnerName(environmentId: EnvironmentId): string {
  return useAtomValue(
    environmentServerConfigsAtom,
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

/** Whether a tag shared this thread with the viewer, who reads it and answers with notes. */
export function useIsSharedWithViewer(
  environmentId: EnvironmentId,
  thread: { readonly createdByPersonId?: PersonId | undefined } | null,
): boolean {
  const people = useEnvironmentPeople(environmentId);
  return thread !== null && isSharedWithViewer(thread, people);
}
