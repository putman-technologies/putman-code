import type { AttributeValue } from "@distilled.cloud/aws/dynamodb";
import * as Effect from "effect/Effect";

import { metaKey } from "./store.ts";

type Key = Readonly<Record<string, AttributeValue | undefined>>;

/** The table and identity operations account deletion needs, so its paging can be tested. */
export interface DeletionStore<EFence, EList, EDelete, EIdentity> {
  /** Marks the account as being deleted; every later write checks this mark. */
  readonly fence: (sub: string) => Effect.Effect<void, EFence>;
  /** One page of the user's row keys, with where the next page starts. */
  readonly listKeys: (
    sub: string,
    start: Key | undefined,
  ) => Effect.Effect<{ readonly keys: readonly Key[]; readonly next: Key | undefined }, EList>;
  /** Deletes up to 25 rows. */
  readonly deleteKeys: (keys: readonly Key[]) => Effect.Effect<void, EDelete>;
  /** Removes what lives outside the table, ending with the sign-in itself. Must tolerate a rerun. */
  readonly deleteIdentity: (sub: string) => Effect.Effect<void, EIdentity>;
}

const isMeta = (key: Key) => {
  const sk = key["sk"];
  return sk !== undefined && "S" in sk && sk.S === metaKey;
};

/**
 * Deletes page by page, so memory stays flat however much an account holds. A run cut short by
 * the Lambda timeout can be repeated: the fence stays up, and every step only removes what is left.
 * The META row keeps the fence until it expires.
 */
export const deleteAccountData = Effect.fn("PutmanPlus.deleteAccountData")(function* <
  EFence,
  EList,
  EDelete,
  EIdentity,
>(store: DeletionStore<EFence, EList, EDelete, EIdentity>, sub: string) {
  yield* store.fence(sub);
  let start: Key | undefined;
  do {
    const page = yield* store.listKeys(sub, start);
    const keys = page.keys.filter((key) => !isMeta(key));
    const batches = Array.from({ length: Math.ceil(keys.length / 25) }, (_, index) =>
      keys.slice(index * 25, index * 25 + 25),
    );
    yield* Effect.forEach(batches, store.deleteKeys, { concurrency: 4, discard: true });
    start = page.next;
  } while (start);
  yield* store.deleteIdentity(sub);
});
