import type { PutmanPlusChange, PutmanPlusItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { itemKey, itemRow, planPush, readItem } from "./store.ts";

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
