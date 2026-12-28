import type { ThreadSubagentOverviewRow } from "@t3tools/client-runtime/state/thread-subagents";
import { describe, expect, it } from "vite-plus/test";

import { crewWhere, crewWorkers } from "./crew.logic";

const row = (fields: Record<string, unknown>) => fields as unknown as ThreadSubagentOverviewRow;

describe("crewWhere", () => {
  it("names the linked machine a remote worker runs on", () => {
    expect(
      crewWhere(row({ subagent: { remoteChild: { label: "server1" } }, childShell: null }), null),
    ).toEqual({ kind: "remote", label: "server1" });
  });

  it("tells a worktree apart from the parent's own checkout", () => {
    expect(crewWhere(row({ childShell: { worktreePath: "/w/feature" } }), "/w/main")).toEqual({
      kind: "worktree",
    });
    expect(crewWhere(row({ childShell: { worktreePath: "/w/main" } }), "/w/main")).toEqual({
      kind: "here",
    });
    expect(crewWhere(row({ childShell: null }), "/w/main")).toEqual({ kind: "here" });
  });
});

describe("crewWorkers", () => {
  it("shows the first direct workers and counts the rest", () => {
    const rows = [
      row({ key: "a", depth: 0 }),
      row({ key: "a1", depth: 1 }),
      row({ key: "b", depth: 0 }),
      row({ key: "c", depth: 0 }),
    ];
    const { shown, hiddenCount } = crewWorkers(rows, 2);
    expect(shown.map((entry) => entry.key)).toEqual(["a", "b"]);
    expect(hiddenCount).toBe(1);
  });

  it("counts nothing hidden when all fit", () => {
    expect(crewWorkers([row({ key: "a", depth: 0 })], 4).hiddenCount).toBe(0);
    expect(crewWorkers([], 4)).toEqual({ shown: [], hiddenCount: 0 });
  });
});
