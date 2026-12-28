import { useAtomValue } from "@effect/atom-react";
import {
  canActInThread,
  createPeopleEnvironmentAtoms,
  environmentPeopleOf,
  type EnvironmentPeople,
  offersPeople,
} from "@t3tools/client-runtime/state/people";
import type { EnvironmentId, PersonId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations, environmentSummaries } from "./presentation";

export const peopleEnvironment = createPeopleEnvironmentAtoms(connectionAtomRuntime);

const offersPeopleAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    offersPeople(get(environmentPresentations.serverConfigsAtom).get(environmentId)),
  ).pipe(Atom.withLabel(`people:offered:${environmentId}`)),
);

const directoryPeopleAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(peopleEnvironment.directory({ environmentId, input: {} }));
    return AsyncResult.isSuccess(result) ? environmentPeopleOf(result.value) : null;
  }).pipe(Atom.withLabel(`people:directory-people:${environmentId}`)),
);

/** An environment's people, or null while it has none; only a server that has people is asked. */
export const environmentPeopleAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): EnvironmentPeople | null =>
    get(offersPeopleAtom(environmentId)) ? get(directoryPeopleAtom(environmentId)) : null,
  ).pipe(Atom.withLabel(`people:environment:${environmentId}`)),
);

const NO_PEOPLE: ReadonlyMap<EnvironmentId, EnvironmentPeople> = new Map();
const NO_ENVIRONMENT_PEOPLE = Atom.make<EnvironmentPeople | null>(null).pipe(
  Atom.withLabel("people:environment:none"),
);

/** Every connected environment that has people. Empty, and the same map, for an owner alone. */
export const peopleByEnvironmentAtom = Atom.make((get) => {
  const found = get(environmentSummaries.environmentIdsAtom).flatMap((environmentId) => {
    const people = get(environmentPeopleAtom(environmentId));
    return people === null ? [] : [[environmentId, people] as const];
  });
  return found.length === 0 ? NO_PEOPLE : new Map(found);
}).pipe(Atom.withLabel("people:by-environment"));

export function useEnvironmentPeople(
  environmentId: EnvironmentId | null,
): EnvironmentPeople | null {
  return useAtomValue(
    environmentId === null ? NO_ENVIRONMENT_PEOPLE : environmentPeopleAtom(environmentId),
  );
}

/** Read when a menu opens: the owner acts in every thread, a member only in the ones they started. */
export const readCanActInThread = (
  environmentId: EnvironmentId,
  thread: { readonly createdByPersonId?: PersonId | undefined },
) => canActInThread(thread, appAtomRegistry.get(environmentPeopleAtom(environmentId)));
