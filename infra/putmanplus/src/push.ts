import {
  PUTMAN_PLUS_MAX_PUSH_BYTES,
  putmanPlusValueBytes,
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

export type PushResult =
  | {
      readonly _tag: "Pushed";
      readonly seq: number;
      readonly superseded: readonly PutmanPlusItem[];
      readonly committed: boolean;
    }
  | { readonly _tag: "TooLarge" | "Deleted" | "Busy" };

export const pushChanges = Effect.fn("PutmanPlus.pushChanges")(function* <E>(
  store: PushStore<E>,
  sub: string,
  request: PutmanPlusPushRequest,
) {
  const bytes = request.changes.reduce(
    (total, change) => total + putmanPlusValueBytes(change.value),
    0,
  );
  if (bytes > PUTMAN_PLUS_MAX_PUSH_BYTES) return { _tag: "TooLarge" } as PushResult;
  const keys = [...new Set(request.changes.map(itemKey))];
  for (let attempt = 0; attempt < 5; attempt++) {
    // The counter is read first so every stored copy below is at least as new as `seq`.
    const { counter, deleted } = yield* store.readAccount(sub);
    if (deleted) return { _tag: "Deleted" } as PushResult;
    const { apply, superseded } = planPush(request.changes, yield* store.readStored(sub, keys));
    if (apply.length === 0)
      return { _tag: "Pushed", seq: counter, superseded, committed: false } as PushResult;
    if (!(yield* store.commit(sub, request.deviceId, counter, apply))) continue;
    return {
      _tag: "Pushed",
      seq: counter + apply.length,
      superseded,
      committed: true,
    } as PushResult;
  }
  return { _tag: "Busy" } as PushResult;
});
