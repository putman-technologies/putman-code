import { useAtomValue } from "@effect/atom-react";
import {
  createPeopleEnvironmentAtoms,
  environmentPeopleOf,
  isOwnThread,
  offersPeople,
  type EnvironmentPeople,
} from "@t3tools/client-runtime/state/people";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, PeopleDirectory } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { serverEnvironment } from "./server.ts";
import { environmentServerConfigsAtom } from "./threadList.ts";

export const peopleEnvironment = createPeopleEnvironmentAtoms(connectionAtomRuntime);

const offersPeopleAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => offersPeople(get(serverEnvironment.configValueAtom(environmentId)))).pipe(
    Atom.withLabel(`nitro:people:offered:${environmentId}`),
  ),
);

// One value per directory, so a resubscribe that sends the same directory re-renders no row.
const peopleByDirectory = new WeakMap<PeopleDirectory, EnvironmentPeople | null>();

/** apps/mobile's environmentPeopleAtom: null unless the server offers people and someone was added. */
export const environmentPeopleAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): EnvironmentPeople | null => {
    if (!get(offersPeopleAtom(environmentId))) return null;
    const directory = AsyncResult.getOrElse(
      get(peopleEnvironment.directory({ environmentId, input: {} })),
      () => null,
    );
    if (directory === null) return null;
    let people = peopleByDirectory.get(directory);
    if (people === undefined) {
      people = environmentPeopleOf(directory);
      peopleByDirectory.set(directory, people);
    }
    return people;
  }).pipe(Atom.withLabel(`nitro:people:${environmentId}`)),
);

const NO_PEOPLE: ReadonlyMap<EnvironmentId, EnvironmentPeople> = new Map();
let previousPeopleByEnvironment = NO_PEOPLE;

/** The environments that have people. Empty for an owner who never added anyone. */
export const peopleByEnvironmentAtom = Atom.make((get) => {
  const next = new Map<EnvironmentId, EnvironmentPeople>();
  for (const environmentId of get(environmentServerConfigsAtom).keys()) {
    const people = get(environmentPeopleAtom(environmentId));
    if (people !== null) next.set(environmentId, people);
  }
  const previous = previousPeopleByEnvironment;
  if (
    next.size === previous.size &&
    [...next].every(([environmentId, people]) => previous.get(environmentId) === people)
  ) {
    return previous;
  }
  previousPeopleByEnvironment = next;
  return next;
}).pipe(Atom.withLabel("nitro:people:by-environment"));

export function useEnvironmentPeople(environmentId: EnvironmentId) {
  return useAtomValue(environmentPeopleAtom(environmentId));
}

/** `threads` without the ones someone else started; environments without people keep all. */
export function mineOnlyThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  peopleByEnvironment: ReadonlyMap<EnvironmentId, EnvironmentPeople>,
): ReadonlyArray<EnvironmentThreadShell> {
  return peopleByEnvironment.size === 0
    ? threads
    : threads.filter((thread) =>
        isOwnThread(thread, peopleByEnvironment.get(thread.environmentId) ?? null),
      );
}
