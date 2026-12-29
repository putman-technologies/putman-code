import {
  type ModelSelection,
  type PeopleDirectory,
  type PersonId,
  type PersonSummary,
  type ServerConfig,
  WS_METHODS,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { initialsOf } from "../accountInitials.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** The people on one environment, and the owner's changes to them. */
export function createPeopleEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** The whole directory, sent again after every change, so a change needs no refresh here. */
    directory: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:people:directory",
      tag: WS_METHODS.peopleSubscribe,
    }),
    mutate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:people:mutate",
      tag: WS_METHODS.peopleMutate,
    }),
    /** A member adds their own Claude or ChatGPT, or removes one of theirs. */
    ownAgent: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:people:own-agent",
      tag: WS_METHODS.peopleOwnAgent,
    }),
  };
}

/** Older servers keep adding a member's agents to the owner. */
export const offersOwnAgents = (config: Pick<ServerConfig, "environment"> | null | undefined) =>
  config?.environment.capabilities.ownAgents === true;

/** Older servers have no people RPCs, and would mint an owner's link for a member's invite. */
export const offersPeople = (config: Pick<ServerConfig, "environment"> | null | undefined) =>
  config?.environment.capabilities.people === true;

/**
 * Who is looking, and everyone the owner added. Null while an environment has no people, so
 * every person feature stays off and an owner who never added anyone sees nothing new.
 */
export interface EnvironmentPeople {
  /** Absent: the viewer is the owner. */
  readonly selfPersonId: PersonId | undefined;
  /** Removed members stay, so what they left still names them. */
  readonly byId: ReadonlyMap<PersonId, PersonSummary>;
}

export function environmentPeopleOf(
  directory: PeopleDirectory | null | undefined,
): EnvironmentPeople | null {
  if (directory == null || directory.people.length === 0) return null;
  return {
    selfPersonId: directory.selfPersonId,
    byId: new Map(directory.people.map((person) => [person.personId, person])),
  };
}

/** Members still on the environment, by name. */
export const activePeople = (people: EnvironmentPeople | null): ReadonlyArray<PersonSummary> =>
  people === null
    ? []
    : [...people.byId.values()]
        .filter((person) => person.removedAt === undefined)
        .sort((a, b) => a.name.localeCompare(b.name));

/** A thread is the viewer's when they started it; a thread without a person is the owner's. */
export const isOwnThread = (
  thread: { readonly createdByPersonId?: PersonId | undefined },
  people: EnvironmentPeople | null,
): boolean => people === null || thread.createdByPersonId === people.selfPersonId;

/** The owner acts in every thread; a member only in the ones they started. */
export const canActInThread = (
  thread: { readonly createdByPersonId?: PersonId | undefined },
  people: EnvironmentPeople | null,
): boolean =>
  people === null ||
  people.selfPersonId === undefined ||
  thread.createdByPersonId === people.selfPersonId;

export interface PersonBadge {
  readonly name: string;
  readonly initials: string;
}

const OWNER_NAME = msg({ context: "the person who owns a shared environment" })`Owner`;
const UNKNOWN_PERSON_NAME = msg({
  context: "a person no longer known to the environment",
})`Someone`;

/**
 * Who started a thread or typed a message, when that was someone other than the viewer.
 * `personId` absent means the owner.
 */
export function otherPersonBadge(
  personId: PersonId | undefined,
  people: EnvironmentPeople | null,
  resolve: M = mFallback,
): PersonBadge | null {
  if (people === null || personId === people.selfPersonId) return null;
  const name =
    personId === undefined
      ? resolve(OWNER_NAME)
      : (people.byId.get(personId)?.name ?? resolve(UNKNOWN_PERSON_NAME));
  return { name, initials: initialsOf(name, "") };
}

/**
 * The server starts a fork of a thread that signs in as someone else on the forker's own instance.
 * A side chat sent with the source composer's model would ask for the source's instance again, so
 * it keeps the side chat's own model instead.
 */
export const forkStartModelSelection = (
  selection: ModelSelection,
  source: { readonly modelSelection: ModelSelection } | null | undefined,
  fork: { readonly modelSelection: ModelSelection },
): ModelSelection =>
  source != null &&
  selection.instanceId === source.modelSelection.instanceId &&
  fork.modelSelection.instanceId !== source.modelSelection.instanceId
    ? fork.modelSelection
    : selection;
