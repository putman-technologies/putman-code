import {
  PUTMAN_PLUS_MAX_SUPERSEDED_WIRE_BYTES,
  type PutmanPlusChange,
  type PutmanPlusItem,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { boundSuperseded, pushChanges, type PushStore } from "./push.ts";
import { itemKey } from "./store.ts";

const change = (changedAt: number): PutmanPlusChange => ({
  collection: "setting",
  id: "chatWidth",
  value: '"narrow"',
  changedAt,
});
const cloud = (value: string, changedAt: number, seq: number): PutmanPlusItem => ({
  ...change(changedAt),
  value,
  seq,
  deviceId: "other-device",
});

/** A one-item table where another device's commit lands between this push's first and second read. */
function racingStore() {
  let counter = 1;
  let item = cloud('"wide"', 200, 1);
  let reads = 0;
  const read = <A>(value: () => A) =>
    Effect.sync(() => {
      if (++reads === 2) {
        counter = 2;
        item = cloud('"wider"', 300, 2);
      }
      return value();
    });
  const store: PushStore<never> = {
    readAccount: () => read(() => ({ counter, deleted: false })),
    readStored: () => read(() => new Map([[itemKey(item), item]])),
    commit: () => Effect.succeed(false),
  };
  return store;
}

describe("pushChanges", () => {
  it.effect("never returns a superseded copy older than the returned seq", () =>
    Effect.gen(function* () {
      const result = yield* pushChanges(racingStore(), "sub", {
        deviceId: "device-aaaaaaaa",
        changes: [change(100)],
      });
      // A device that pulls from `seq` must not miss anything newer than what push handed back.
      expect(result).toEqual({
        _tag: "Pushed",
        seq: 1,
        superseded: [cloud('"wider"', 300, 2)],
        deferred: [],
        committed: false,
      });
    }),
  );

  it.effect("re-reads and retries when another push moves the counter first", () =>
    Effect.gen(function* () {
      let counter = 4;
      const commits: number[] = [];
      const store: PushStore<never> = {
        readAccount: () => Effect.sync(() => ({ counter, deleted: false })),
        readStored: () => Effect.succeed(new Map()),
        commit: (_sub, _device, expected, apply) =>
          Effect.sync(() => {
            commits.push(expected);
            if (commits.length === 1) {
              counter = 5;
              return false;
            }
            counter = expected + apply.length;
            return true;
          }),
      };
      const result = yield* pushChanges(store, "sub", {
        deviceId: "device-aaaaaaaa",
        changes: [change(100)],
      });
      expect(commits).toEqual([4, 5]);
      expect(result).toEqual({
        _tag: "Pushed",
        seq: 6,
        superseded: [],
        deferred: [],
        committed: true,
      });
    }),
  );

  it.effect("caps a push at 3.5 MB of UTF-8, counting multibyte text by its encoded size", () =>
    Effect.gen(function* () {
      const store: PushStore<never> = {
        readAccount: () => Effect.succeed({ counter: 0, deleted: false }),
        readStored: () => Effect.succeed(new Map()),
        commit: () => Effect.succeed(true),
      };
      const push = (values: readonly string[]) =>
        pushChanges(store, "sub", {
          deviceId: "device-aaaaaaaa",
          changes: values.map((value, index) => ({
            collection: "setting",
            id: `item${index}`,
            value,
            changedAt: 1,
          })),
        });
      // 50 values of 70,000 bytes is exactly the limit.
      const atLimit = Array.from({ length: 50 }, () => "x".repeat(70_000));
      expect((yield* push(atLimit))._tag).toBe("Pushed");
      expect((yield* push([...atLimit, "x"]))._tag).toBe("TooLarge");
      // One euro sign is three bytes, so 1,166,667 of them pass the limit.
      expect((yield* push(["\u20ac".repeat(1_166_667)]))._tag).toBe("TooLarge");
      expect((yield* push(["\u20ac".repeat(1_166_666)]))._tag).toBe("Pushed");
    }),
  );

  it.effect("refuses a push whose JSON would outgrow the Lambda request, escapes counted", () =>
    Effect.gen(function* () {
      const store: PushStore<never> = {
        readAccount: () => Effect.succeed({ counter: 0, deleted: false }),
        readStored: () => Effect.succeed(new Map()),
        commit: () => Effect.succeed(true),
      };
      // 50 values of 65,536 backslashes are 3.3 MB, under the value cap, but over 13 MB once escaped.
      const changes = Array.from({ length: 50 }, (_, index) => ({
        collection: "setting" as const,
        id: `item${index}`,
        value: "\\".repeat(65_536),
        changedAt: 1,
      }));
      const result = yield* pushChanges(store, "sub", { deviceId: "device-aaaaaaaa", changes });
      expect(result._tag).toBe("TooLarge");
    }),
  );

  it("names conflicts that don't fit the reply instead of dropping them", () => {
    // 40 cloud copies of 192 KB each would make a reply far over Lambda's 6 MB.
    const copies = Array.from({ length: 40 }, (_, index) => ({
      ...cloud("\u20ac".repeat(65_536), 9, index + 1),
      id: `row${index}`,
    }));
    const { superseded, deferred } = boundSuperseded(copies);
    expect(superseded.length).toBeGreaterThan(0);
    expect(superseded.length + deferred.length).toBe(40);
    expect(deferred[0]).toEqual({ collection: "setting", id: `row${superseded.length}` });
    // The whole reply, as UTF-8 inside the Lambda response, stays under the 6 MB limit.
    const reply = JSON.stringify(JSON.stringify({ seq: 40, superseded, deferred }));
    const bytes = new TextEncoder().encode(reply).length;
    expect(bytes).toBeLessThanOrEqual(PUTMAN_PLUS_MAX_SUPERSEDED_WIRE_BYTES + 16 * 1024);
    expect(bytes).toBeLessThan(6 * 1024 * 1024);
  });

  it.effect("refuses pushes once account deletion has started", () =>
    Effect.gen(function* () {
      const store: PushStore<never> = {
        readAccount: () => Effect.succeed({ counter: 3, deleted: true }),
        readStored: () => Effect.die("must not read items"),
        commit: () => Effect.die("must not commit"),
      };
      const result = yield* pushChanges(store, "sub", {
        deviceId: "device-aaaaaaaa",
        changes: [change(100)],
      });
      expect(result).toEqual({ _tag: "Deleted" });
    }),
  );
});
