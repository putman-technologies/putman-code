import type { AttributeValue } from "@distilled.cloud/aws/dynamodb";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { deleteAccountData, type DeletionStore } from "./deletion.ts";

class Timeout extends Schema.TaggedError<Timeout>()("Timeout", {}) {}

type Key = Record<string, AttributeValue>;
const key = (sk: string): Key => ({ pk: { S: "USER#sub" }, sk: { S: sk } });

/** A partition of `rows` item rows plus META, listed `pageSize` keys at a time. */
function table(rows: number, pageSize: number) {
  const stored = new Map<string, Key>([["META", key("META")]]);
  for (let index = 0; index < rows; index++) {
    const sk = `ITEM#setting#${String(index).padStart(4, "0")}`;
    stored.set(sk, key(sk));
  }
  const events: string[] = [];
  let failDeletesAfter = Number.POSITIVE_INFINITY;
  const store: DeletionStore<never, never, Timeout, never> = {
    fence: () => Effect.sync(() => void events.push("fence")),
    listKeys: (_sub, start) =>
      Effect.sync(() => {
        const sorted = [...stored.keys()].sort();
        // Like ExclusiveStartKey: start after that key, even once it has been deleted.
        const after = start?.["sk"] && "S" in start["sk"] ? start["sk"].S : null;
        const from = after === null ? 0 : sorted.filter((sk) => sk <= after).length;
        const page = sorted.slice(from, from + pageSize);
        events.push(`list ${page.length}`);
        const last = page.at(-1);
        return {
          keys: page.map((sk) => stored.get(sk)!),
          next: from + pageSize < sorted.length && last ? key(last) : undefined,
        };
      }),
    deleteKeys: (keys) =>
      failDeletesAfter-- <= 0
        ? Effect.fail(new Timeout())
        : Effect.sync(() => {
            for (const row of keys)
              stored.delete(String(row["sk"] && "S" in row["sk"] ? row["sk"].S : ""));
          }),
    deleteIdentity: () => Effect.sync(() => void events.push("identity")),
    release: () => Effect.sync(() => void events.push("release")),
  };
  return {
    store,
    events,
    remaining: () => [...stored.keys()],
    failAfterBatches: (count: number) => {
      failDeletesAfter = count;
    },
  };
}

describe("deleteAccountData", () => {
  it.effect("deletes every page and keeps only the fence row", () =>
    Effect.gen(function* () {
      const account = table(250, 100);
      yield* deleteAccountData(account.store, "sub");
      expect(account.events.filter((event) => event.startsWith("list")).length).toBeGreaterThan(2);
      expect(account.events[0]).toBe("fence");
      expect(account.events.slice(-2)).toEqual(["identity", "release"]);
      expect(account.remaining()).toEqual(["META"]);
    }),
  );

  it.effect("finishes on a second run after the first is cut short", () =>
    Effect.gen(function* () {
      const account = table(250, 100);
      account.failAfterBatches(5);
      const interrupted = yield* Effect.exit(deleteAccountData(account.store, "sub"));
      expect(Exit.isFailure(interrupted)).toBe(true);
      expect(account.events).not.toContain("identity");
      expect(account.events).not.toContain("release");
      expect(account.remaining().length).toBeGreaterThan(1);

      account.failAfterBatches(Number.POSITIVE_INFINITY);
      yield* deleteAccountData(account.store, "sub");
      expect(account.remaining()).toEqual(["META"]);
      expect(account.events.filter((event) => event === "fence")).toHaveLength(2);
      expect(account.events.slice(-2)).toEqual(["identity", "release"]);
    }),
  );
});
