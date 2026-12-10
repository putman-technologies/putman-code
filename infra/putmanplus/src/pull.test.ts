import type { PutmanPlusItem } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { pullChanges, type QueryBySeq } from "./pull.ts";

const item = (id: string, value: string, seq: number): PutmanPlusItem => ({
  collection: "setting",
  id,
  value,
  changedAt: seq,
  seq,
  deviceId: "other-device",
});

describe("pullChanges", () => {
  it.effect("delivers both halves of a push that commits while a pull runs", () =>
    Effect.gen(function* () {
      // Before: a@1 and b@2, counter 2. A push moves both to a@3 and b@4 while the first query
      // runs; that query sees b's new row but neither of a's.
      const before = [item("a", "old", 1), item("b", "old", 2)];
      const after = [item("a", "new", 3), item("b", "new", 4)];
      let reads = 0;
      const query: QueryBySeq<never> = (since) =>
        Effect.sync(() => {
          reads++;
          const visible = reads === 1 ? [after[1]!] : after;
          return { items: visible.filter((row) => row.seq > since), more: false };
        });

      const device = new Map(before.map((row) => [row.id, row]));
      // The device pulls from 0 with the counter it read before the query, then pulls again.
      const first = yield* pullChanges(2, 0, query);
      for (const row of first.items) device.set(row.id, row);
      const second = yield* pullChanges(4, first.seq, query);
      for (const row of second.items) device.set(row.id, row);

      expect(first.seq).toBe(2);
      expect([...device.values()].map((row) => `${row.id}=${row.value}`)).toEqual([
        "a=new",
        "b=new",
      ]);
    }),
  );
});
