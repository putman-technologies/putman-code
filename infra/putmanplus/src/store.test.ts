import type { PutmanPlusChange, PutmanPlusItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { acceptsToken, itemKey, itemRow, planPush, pullCursor, readItem } from "./store.ts";

const change = (id: string, changedAt: number, value: string | null = "x"): PutmanPlusChange => ({
  collection: "setting",
  id,
  value,
  changedAt,
});
const stored = (id: string, changedAt: number): PutmanPlusItem => ({
  ...change(id, changedAt, "cloud"),
  seq: 7,
  deviceId: "other-device",
});

describe("planPush", () => {
  it("keeps the newer cloud copy when an offline device pushes an older edit", () => {
    const cloud = stored("theme", 200);
    const plan = planPush([change("theme", 100)], new Map([[itemKey(cloud), cloud]]));
    expect(plan.apply).toEqual([]);
    expect(plan.superseded).toEqual([cloud]);
  });

  it("applies newer edits and retried pushes with the same timestamp", () => {
    const cloud = stored("theme", 200);
    const plan = planPush(
      [change("theme", 200, "retry"), change("chatWidth", 50)],
      new Map([[itemKey(cloud), cloud]]),
    );
    expect(plan.apply).toEqual([change("theme", 200, "retry"), change("chatWidth", 50)]);
    expect(plan.superseded).toEqual([]);
  });

  it("collapses repeated edits of one item in a batch to the latest", () => {
    const plan = planPush([change("theme", 300, "c"), change("theme", 100, "a")], new Map());
    expect(plan.apply).toEqual([change("theme", 300, "c")]);
  });
});

describe("item rows", () => {
  it("round-trips deletions as tombstones without a value attribute", () => {
    const row = itemRow("user", "device-1234", change("theme", 5, null), 9);
    expect(row.value).toBeUndefined();
    expect(readItem(row)).toEqual({ ...change("theme", 5, null), seq: 9, deviceId: "device-1234" });
  });
});

describe("pullCursor", () => {
  it("stops at the counter read before the query when a push lands during it", () => {
    // Items up to seq 4 were committed before the counter read; seq 6 arrived mid-query.
    expect(pullCursor(2, 4, 6, false)).toBe(4);
    expect(pullCursor(2, 4, 6, true)).toBe(4);
  });

  it("advances to the last item of a full page that is already settled", () => {
    expect(pullCursor(0, 900, 200, true)).toBe(200);
  });

  it("moves to the counter when nothing is left and never goes backwards", () => {
    expect(pullCursor(3, 10, undefined, false)).toBe(10);
    expect(pullCursor(12, 10, undefined, false)).toBe(12);
  });
});

describe("acceptsToken", () => {
  const account = { counter: 3, signedOutAt: 0, deleted: false };

  it("accepts tokens when the account was never signed out everywhere", () => {
    expect(acceptsToken(account, 1_700_000_000)).toBe(true);
  });

  it("rejects tokens from before and from the same second as sign out everywhere", () => {
    const signedOut = { ...account, signedOutAt: 1_700_000_100 };
    expect(acceptsToken(signedOut, 1_700_000_099)).toBe(false);
    expect(acceptsToken(signedOut, 1_700_000_100)).toBe(false);
    expect(acceptsToken(signedOut, 1_700_000_101)).toBe(true);
  });

  it("rejects every token once deletion starts, except to finish deleting", () => {
    const deleting = { ...account, deleted: true };
    expect(acceptsToken(deleting, 1_700_000_000)).toBe(false);
    expect(acceptsToken(deleting, 1_700_000_000, true)).toBe(true);
  });
});
