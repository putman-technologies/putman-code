import {
  type HelpPerson,
  type ModelSelection,
  type PeopleDirectory,
  type PersonId,
  type PersonSummary,
  type ProviderInstanceConfig,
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
  /** Older servers show everyone on a shared project all of its threads. */
  readonly privateThreads: boolean;
}

export function environmentPeopleOf(
  directory: PeopleDirectory | null | undefined,
): EnvironmentPeople | null {
  if (directory == null || directory.people.length === 0) return null;
  return {
    selfPersonId: directory.selfPersonId,
    byId: new Map(directory.people.map((person) => [person.personId, person])),
    privateThreads: directory.privateThreads === true,
  };
}

/** Members still on the environment, by name. */
export const activePeople = (people: EnvironmentPeople | null): ReadonlyArray<PersonSummary> =>
  people === null
    ? []
    : [...people.byId.values()]
        .filter((person) => person.removedAt === undefined)
        .sort((a, b) => a.name.localeCompare(b.name));

/** A member signs in to the agents bound to them without managing the environment's providers. */
export const isOwnAgent = (
  instance: Pick<ProviderInstanceConfig, "personId"> | undefined,
  people: Pick<EnvironmentPeople, "selfPersonId"> | null,
): boolean => people?.selfPersonId !== undefined && instance?.personId === people.selfPersonId;

/** A thread is the viewer's when they started it; a thread without a person is the owner's. */
export const isOwnThread = (
  thread: { readonly createdByPersonId?: PersonId | undefined },
  people: EnvironmentPeople | null,
): boolean => people === null || thread.createdByPersonId === people.selfPersonId;

/**
 * People act only in threads they started; a tag lets others read and leave notes. The owner also
 * acts in a removed member's, and on older servers in every thread.
 */
export const canActInThread = (
  thread: { readonly createdByPersonId?: PersonId | undefined },
  people: EnvironmentPeople | null,
): boolean =>
  isOwnThread(thread, people) ||
  (people?.selfPersonId === undefined &&
    (people?.privateThreads !== true ||
      people.byId.get(thread.createdByPersonId!)?.removedAt !== undefined));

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
 * `personId` absent means the owner, and `ownerName` is what they asked to be called.
 */
export function otherPersonBadge(
  personId: PersonId | undefined,
  people: EnvironmentPeople | null,
  ownerName: string,
  resolve: M = mFallback,
): PersonBadge | null {
  if (people === null || personId === people.selfPersonId) return null;
  const name =
    personId === undefined
      ? ownerName.trim() || resolve(OWNER_NAME)
      : (people.byId.get(personId)?.name ?? resolve(UNKNOWN_PERSON_NAME));
  return { name, initials: initialsOf(name, "") };
}

/** Someone the viewer can tag in a thread they started. */
export interface MentionablePerson {
  readonly person: HelpPerson;
  readonly name: string;
}

/** Everyone else still on the environment; `ownerName` is what its owner asked to be called. */
export function mentionablePeople(
  people: EnvironmentPeople | null,
  ownerName: string,
  resolve: M = mFallback,
): ReadonlyArray<MentionablePerson> {
  if (people === null || !people.privateThreads) return [];
  return [
    ...(people.selfPersonId === undefined
      ? []
      : [{ person: null, name: ownerName.trim() || resolve(OWNER_NAME) }]),
    ...activePeople(people).flatMap(({ personId, name }) =>
      personId === people.selfPersonId ? [] : [{ person: personId, name }],
    ),
  ];
}

/** The people an `@` query could name, matched from the start of any word in their name. */
export function matchMentionablePeople(
  mentionable: ReadonlyArray<MentionablePerson>,
  query: string,
): ReadonlyArray<MentionablePerson> {
  const key = mentionKey(query.trim());
  return mentionable.filter(({ name }) =>
    mentionKey(name)
      .split(/\s+/u)
      .some((_, index, words) => words.slice(index).join(" ").startsWith(key)),
  );
}

const mentionKey = (text: string) => text.normalize("NFC").toLocaleLowerCase();

/** What can follow a name without it being part of a longer word, path or address. */
const ENDS_MENTION = /^(?![\p{L}\p{N}_@/\\-])(?!\.[\p{L}\p{N}])/u;

/**
 * The people a message names as `@Full Name`, or `@First` while only one of them has that first
 * name. Code is skipped, so a pasted decorator or handle tags nobody.
 */
export function mentionedPeople(
  text: string,
  mentionable: ReadonlyArray<MentionablePerson>,
): ReadonlyArray<MentionablePerson> {
  if (mentionable.length === 0 || !text.includes("@")) return [];
  const firstNames = mentionable.map(({ name }) => mentionKey(name).split(/\s+/u)[0]!);
  const handles = mentionable
    .flatMap((target, index) => {
      const first = firstNames[index]!;
      const unique = firstNames.filter((name) => name === first).length === 1;
      return [mentionKey(target.name), ...(unique ? [first] : [])].map((key) => ({ key, target }));
    })
    .sort((left, right) => right.key.length - left.key.length);
  const prose = mentionKey(text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/gu, " "));
  const found = new Set<MentionablePerson>();
  for (const match of prose.matchAll(/(?<=^|[\s(])@/gu)) {
    const rest = prose.slice(match.index + 1);
    const handle = handles.find(
      ({ key }) => rest.startsWith(key) && ENDS_MENTION.test(rest.slice(key.length)),
    );
    if (handle !== undefined) found.add(handle.target);
  }
  return [...found];
}

/** Whether a composer's `@word` token is a person, not a file. */
export const tokenNamesPerson = (
  source: string,
  mentionable: ReadonlyArray<MentionablePerson>,
): boolean => source.startsWith("@") && mentionedPeople(source, mentionable).length > 0;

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
