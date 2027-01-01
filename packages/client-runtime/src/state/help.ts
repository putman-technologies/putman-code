import {
  HELP_BODY_MAX_LENGTH,
  type HelpEntry,
  type HelpPerson,
  type PersonId,
  type ServerConfig,
  WS_METHODS,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  canActInThread,
  type EnvironmentPeople,
  mentionedPeople,
  type MentionablePerson,
} from "./people.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Help requests and notes on one environment's members' threads. */
export function createHelpEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Every entry the session may see, sent again after every change. */
    entries: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:help:entries",
      tag: WS_METHODS.helpSubscribe,
    }),
    post: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:help:post",
      tag: WS_METHODS.helpPost,
    }),
    untag: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:help:untag",
      tag: WS_METHODS.helpUntag,
    }),
  };
}

/** Servers before 2.0.0-beta.2 have no help RPCs. */
export const offersHelp = (config: Pick<ServerConfig, "environment"> | null | undefined) =>
  config?.environment.capabilities.help === true;

/**
 * How the viewer stands to a thread's help: its starter asks, and the people asked answer. On
 * servers without private threads only the owner answers, and everyone else can only read.
 */
export type HelpRole = "answerer" | "requester" | "reader";

export function helpRole(
  people: EnvironmentPeople | null,
  threadCreator: PersonId | undefined,
): HelpRole | null {
  if (people === null) return null;
  if (people.privateThreads) {
    return canActInThread({ createdByPersonId: threadCreator }, people) ? "requester" : "answerer";
  }
  if (threadCreator === undefined) return null;
  if (people.selfPersonId === undefined) return "answerer";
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

const OWNER = msg("Owner");
const SOMEONE = msg("Someone");

export function helpAuthorName(author: HelpAuthor, resolve: M = mFallback): string {
  switch (author.kind) {
    case "you":
      return author.agent ? resolve(msg("Your agent")) : resolve(msg("You"));
    case "owner":
      return author.name || resolve(OWNER);
    case "person":
      return author.agent ? resolve(msg`${{ name: author.name }}'s agent`) : author.name;
  }
}

/** Names a person a thread is shared with, or who started it. */
export const helpPersonName = (
  person: HelpPerson | undefined,
  people: EnvironmentPeople | null,
  ownerName: string,
  resolve: M = mFallback,
): string =>
  person == null
    ? ownerName.trim() || resolve(OWNER)
    : (people?.byId.get(person)?.name ?? resolve(SOMEONE));

/** A thread a tag shared with the viewer: read here and answered with notes, never run. */
export const isSharedWithViewer = (
  thread: { readonly createdByPersonId?: PersonId | undefined },
  people: EnvironmentPeople | null,
): boolean => people?.privateThreads === true && !canActInThread(thread, people);

export type TaggedMessage = { readonly names: string } & (
  | { readonly refusal: string }
  | { readonly refusal: null; readonly body: string; readonly to: ReadonlyArray<HelpPerson> }
);

/**
 * A message that tags people goes to them as a note and shares the thread; no agent gets it. Null
 * when `text` tags nobody, so it is sent as usual.
 */
export function taggedMessage(
  input: {
    readonly text: string;
    readonly mentionable: ReadonlyArray<MentionablePerson>;
    readonly threadStarted: boolean;
    readonly hasAttachmentsOrContext: boolean;
  },
  resolve: M = mFallback,
): TaggedMessage | null {
  const tagged = mentionedPeople(input.text, input.mentionable);
  if (tagged.length === 0) return null;
  const names = tagged.map(({ name }) => name).join(", ");
  const body = input.text.trim();
  if (!input.threadStarted) {
    return { names, refusal: resolve(msg`Start the thread first, then tag ${{ names }} in it.`) };
  }
  if (input.hasAttachmentsOrContext) {
    return {
      names,
      refusal: resolve(
        msg("A message that tags someone carries text only. Remove the attachments."),
      ),
    };
  }
  if (body.length > HELP_BODY_MAX_LENGTH) {
    return {
      names,
      refusal: resolve(
        msg`A message that tags someone can have up to ${{ count: HELP_BODY_MAX_LENGTH }} characters.`,
      ),
    };
  }
  return { names, refusal: null, body, to: tagged.map(({ person }) => person) };
}
