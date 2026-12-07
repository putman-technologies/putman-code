import type { PutmanPlusItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  detectLocalChanges,
  emptySyncState,
  mergeRemote,
  pushBatches,
  settlePush,
  syncKey,
  syncedProjectId,
  type PutmanPlusSyncState,
} from "./putmanPlusSync.ts";

const key = syncKey("setting", "chatWidth");
const item = (value: string | null, changedAt: number, seq = 1): PutmanPlusItem => ({
  collection: "setting",
  id: "chatWidth",
  value,
  changedAt,
  seq,
  deviceId: "other-device",
});
const synced: PutmanPlusSyncState = {
  ...emptySyncState,
  initialized: true,
  known: { [key]: '"normal"' },
};
const settings = (key: string) => key.startsWith("setting#");

describe("PutmanPlus sync", () => {
  it("lets a newer edit from another device beat an older offline edit", () => {
    const edited = detectLocalChanges(synced, new Map([[key, '"narrow"']]), settings, 100);
    const merged = mergeRemote(edited, new Map([[key, '"narrow"']]), [item('"wide"', 200)], 1);
    expect(merged.apply).toEqual(new Map([[key, '"wide"']]));
    expect(merged.state.pending).toEqual({});
    expect(merged.state.known[key]).toBe('"wide"');
  });

  it("keeps a local edit that is newer than the pulled one", () => {
    const edited = detectLocalChanges(synced, new Map([[key, '"narrow"']]), settings, 300);
    const merged = mergeRemote(edited, new Map([[key, '"narrow"']]), [item('"wide"', 200)], 1);
    expect(merged.apply.size).toBe(0);
    expect(merged.state.pending[key]).toEqual({ value: '"narrow"', changedAt: 300 });
  });

  it("restores the cloud on first sync and uploads only what the cloud lacks", () => {
    const local = new Map([
      [key, '"normal"'],
      [syncKey("setting", "diffLayout"), '"split"'],
    ]);
    const merged = mergeRemote(emptySyncState, local, [item('"wide"', 50)], 1);
    expect(merged.apply).toEqual(new Map([[key, '"wide"']]));
    const restored = new Map([...local, [key, '"wide"']]);
    const first = detectLocalChanges(
      { ...merged.state, initialized: true },
      restored,
      settings,
      900,
    );
    expect(first.pending).toEqual({
      [syncKey("setting", "diffLayout")]: { value: '"split"', changedAt: 900 },
    });
  });

  it("turns a removed item into a tombstone and ignores collections it does not own", () => {
    const state = { ...synced, known: { ...synced.known, [syncKey("environment", "vps")]: "{}" } };
    const edited = detectLocalChanges(state, new Map([[key, '"normal"']]), settings, 5);
    expect(edited.pending).toEqual({});
    const all = detectLocalChanges(
      state,
      new Map([[key, '"normal"']]),
      (k) => settings(k) || k.startsWith("environment#"),
      5,
    );
    expect(all.pending).toEqual({ [syncKey("environment", "vps")]: { value: null, changedAt: 5 } });
  });

  it("leaves synced ids alone when this device doesn't own them", () => {
    const newer = syncKey("setting", "fromNewerVersion");
    const state = { ...synced, known: { ...synced.known, [newer]: "true" } };
    const owned = (k: string) => k === key;
    expect(detectLocalChanges(state, new Map([[key, '"normal"']]), owned, 5).pending).toEqual({});
  });

  it("applies the cloud copy when a push loses, and keeps edits made during the push", () => {
    const pending: PutmanPlusSyncState = {
      ...synced,
      pending: { [key]: { value: '"narrow"', changedAt: 10 } },
    };
    const lost = settlePush(
      pending,
      [{ key, value: '"narrow"', changedAt: 10 }],
      [item('"wide"', 20)],
    );
    expect(lost.apply).toEqual(new Map([[key, '"wide"']]));
    expect(lost.state.pending).toEqual({});

    const editedAgain: PutmanPlusSyncState = {
      ...synced,
      pending: { [key]: { value: '"tiny"', changedAt: 30 } },
    };
    const raced = settlePush(editedAgain, [{ key, value: '"narrow"', changedAt: 10 }], []);
    expect(raced.state.known[key]).toBe('"narrow"');
    expect(raced.state.pending[key]).toEqual({ value: '"tiny"', changedAt: 30 });
  });

  it("gives one project id to SSH and HTTPS remotes of the same repository", () => {
    expect(syncedProjectId("git@github.com:Putman-Technologies/putman-code.git")).toBe(
      "github.com/putman-technologies/putman-code",
    );
    expect(syncedProjectId("https://github.com/putman-technologies/putman-code")).toBe(
      "github.com/putman-technologies/putman-code",
    );
  });
});

describe("settlePush with deferred conflicts", () => {
  it("keeps an edit pending when the reply had no room for its cloud copy", () => {
    const other = syncKey("setting", "diffLayout");
    const state: PutmanPlusSyncState = {
      ...synced,
      pending: {
        [key]: { value: '"narrow"', changedAt: 10 },
        [other]: { value: '"split"', changedAt: 10 },
      },
    };
    const settled = settlePush(
      state,
      [
        { key, value: '"narrow"', changedAt: 10 },
        { key: other, value: '"split"', changedAt: 10 },
      ],
      [item('"wide"', 20)],
      [{ collection: "setting", id: "diffLayout" }],
    );
    expect(settled.apply).toEqual(new Map([[key, '"wide"']]));
    expect(settled.state.pending).toEqual({ [other]: { value: '"split"', changedAt: 10 } });
    expect(settled.state.known[other]).toBeUndefined();
  });
});

describe("pushBatches", () => {
  it("splits backslash-heavy values by their escaped size in the Lambda event", () => {
    // Each 65,536-backslash value is 64 KB but about 256 KB once escaped twice.
    const escaped = { wire: "\\".repeat(65_536) };
    const batches = pushBatches(Array.from({ length: 50 }, () => escaped));
    expect(batches.length).toBeGreaterThan(2);
    expect(Math.max(...batches.map((batch) => batch.length))).toBeLessThan(20);
  });

  it("splits by count and keeps multibyte batches under the transaction size", () => {
    expect(
      pushBatches(Array.from({ length: 120 }, () => ({ wire: "x" }))).map((b) => b.length),
    ).toEqual([50, 50, 20]);
    // 60,000 three-byte characters is 180 KB per value, so 19 fit under 3.5 MB.
    const wide = { wire: "\u20ac".repeat(60_000) };
    expect(pushBatches(Array.from({ length: 50 }, () => wide)).map((b) => b.length)).toEqual([
      19, 19, 12,
    ]);
  });
});
