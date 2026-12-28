import type { PersonId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** Who opened the terminals of a thread that does not exist yet: a person, or the owner. */
export type DraftTerminalOpener = { readonly personId: PersonId | undefined };

export interface DraftTerminalsShape {
  /** Records the first opener of `threadId`'s draft terminals, true when this call did. */
  readonly claim: (threadId: string, personId: PersonId | undefined) => Effect.Effect<boolean>;
  readonly openerOf: (threadId: string) => Effect.Effect<DraftTerminalOpener | undefined>;
  /** The drafts whose terminals this person opened first. */
  readonly openedBy: (personId: PersonId) => Effect.Effect<ReadonlyArray<string>>;
}

export const make = (): DraftTerminalsShape => {
  const openers = new Map<string, DraftTerminalOpener>();
  return {
    claim: (threadId, personId) =>
      Effect.sync(() => {
        if (openers.has(threadId)) return false;
        openers.set(threadId, { personId });
        return true;
      }),
    openerOf: (threadId) => Effect.sync(() => openers.get(threadId)),
    openedBy: (personId) =>
      Effect.sync(() =>
        [...openers].flatMap(([threadId, opener]) =>
          opener.personId === personId ? [threadId] : [],
        ),
      ),
  };
};

/**
 * A draft's terminals run as whoever opened them, before any thread names its creator, so only
 * they may use them. One registry serves the whole server.
 */
export const DraftTerminals = Context.Reference<DraftTerminalsShape>("t3/terminal/DraftTerminals", {
  defaultValue: make,
});

/** Whether `personId` may use `threadId`'s draft terminals: nobody opened them yet, or they did. */
export const usableBy = Effect.fnUntraced(function* (threadId: string, personId: PersonId) {
  const opener = yield* (yield* DraftTerminals).openerOf(threadId);
  return opener === undefined || opener.personId === personId;
});

/**
 * Claims a draft's terminals for whoever opens them first. Openers are kept in memory only, so a
 * member who claims a draft first after a restart cannot tell whose scrollback was saved under it:
 * `forgetHistory` drops it rather than replay it to them.
 */
export const claimDraft = Effect.fnUntraced(function* <E>(
  threadId: string,
  personId: PersonId | undefined,
  forgetHistory: Effect.Effect<void, E>,
) {
  const claimed = yield* (yield* DraftTerminals).claim(threadId, personId);
  if (claimed && personId !== undefined) yield* forgetHistory;
});
