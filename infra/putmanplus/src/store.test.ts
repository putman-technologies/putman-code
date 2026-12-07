import type { PutmanPlusChange, PutmanPlusItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { itemKey, itemRow, planPush, pullCursor, readItem } from "./store.ts";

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
