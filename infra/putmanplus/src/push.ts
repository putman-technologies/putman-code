import {
  PUTMAN_PLUS_MAX_PUSH_BYTES,
  PUTMAN_PLUS_MAX_PUSH_WIRE_BYTES,
  PUTMAN_PLUS_MAX_SUPERSEDED_WIRE_BYTES,
  putmanPlusValueBytes,
  putmanPlusWireBytes,
  type PutmanPlusChange,
  type PutmanPlusItem,
  type PutmanPlusPushRequest,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { itemKey, planPush } from "./store.ts";

/** The table operations a push needs, so the race-prone ordering can be tested without AWS. */
export interface PushStore<E> {
  readonly readAccount: (
    sub: string,
  ) => Effect.Effect<{ readonly counter: number; readonly deleted: boolean }, E>;
  readonly readStored: (
    sub: string,
    keys: readonly string[],
  ) => Effect.Effect<ReadonlyMap<string, PutmanPlusItem>, E>;
  /** Writes `apply` as seq `counter + 1...` only if the counter is still `counter`. */
  readonly commit: (
    sub: string,
    deviceId: string,
    counter: number,
    apply: readonly PutmanPlusChange[],
  ) => Effect.Effect<boolean, E>;
}

type Deferred = { readonly collection: PutmanPlusItem["collection"]; readonly id: string };

export type PushResult =
  | {
      readonly _tag: "Pushed";
      readonly seq: number;
      readonly superseded: readonly PutmanPlusItem[];
      readonly deferred: readonly Deferred[];
      readonly committed: boolean;
    }
  | { readonly _tag: "TooLarge" | "Deleted" | "Busy" };

/**
 * Keeps the reply under Lambda's response limit. Copies that don't fit are named instead, so the
 * device keeps those edits pending and pushes them again; at least one copy always goes back.
 */
export function boundSuperseded(items: readonly PutmanPlusItem[]) {
  const superseded: PutmanPlusItem[] = [];
  const deferred: Deferred[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = putmanPlusWireBytes(item);
    if (superseded.length > 0 && bytes + size > PUTMAN_PLUS_MAX_SUPERSEDED_WIRE_BYTES)
      deferred.push({ collection: item.collection, id: item.id });
    else {
      superseded.push(item);
      bytes += size;
    }
  }
  return { superseded, deferred };
}

export const pushChanges = Effect.fn("PutmanPlus.pushChanges")(function* <E>(
  store: PushStore<E>,
  sub: string,
  request: PutmanPlusPushRequest,
) {
  const bytes = request.changes.reduce(
    (total, change) => total + putmanPlusValueBytes(change.value),
    0,
  );
  if (
    bytes > PUTMAN_PLUS_MAX_PUSH_BYTES ||
    putmanPlusWireBytes(request) > PUTMAN_PLUS_MAX_PUSH_WIRE_BYTES
  )
    return { _tag: "TooLarge" } as PushResult;
  const keys = [...new Set(request.changes.map(itemKey))];
  for (let attempt = 0; attempt < 5; attempt++) {
    // The counter is read first so every stored copy below is at least as new as `seq`.
    const { counter, deleted } = yield* store.readAccount(sub);
    if (deleted) return { _tag: "Deleted" } as PushResult;
    const { apply, superseded } = planPush(request.changes, yield* store.readStored(sub, keys));
    const reply = boundSuperseded(superseded);
    if (apply.length === 0)
      return { _tag: "Pushed", seq: counter, ...reply, committed: false } as PushResult;
    if (!(yield* store.commit(sub, request.deviceId, counter, apply))) continue;
    return {
      _tag: "Pushed",
      seq: counter + apply.length,
      ...reply,
      committed: true,
    } as PushResult;
  }
  return { _tag: "Busy" } as PushResult;
});
