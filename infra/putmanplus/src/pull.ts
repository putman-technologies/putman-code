import type { PutmanPlusItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { pullCursor } from "./store.ts";

/** One page of a user's items with `seq` above `since`, in seq order. */
export type QueryBySeq<E> = (
  since: number,
) => Effect.Effect<{ readonly items: readonly PutmanPlusItem[]; readonly more: boolean }, E>;

/**
 * `counter` must be read before the query starts. The query is not a snapshot, so a push that
 * commits during it can show up half applied; the cursor stops at that counter so the rest of
 * the push arrives on the next pull.
 */
export const pullChanges = Effect.fn("PutmanPlus.pullChanges")(function* <E>(
  counter: number,
  since: number,
  query: QueryBySeq<E>,
) {
  const { items, more } = yield* query(since);
  return { items, seq: pullCursor(since, counter, items.at(-1)?.seq, more), more };
});
