import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { reorderProjects, type UiState } from "../../uiStateStore";
import { adjacentProjectGroupKey, planProjectGroupMove } from "./projectOrder.logic";

const local = EnvironmentId.make("local");
const vps = EnvironmentId.make("vps");
const group = (key: string, pinned = false, environments = [local]) => ({
  projectKey: key,
  pinned,
  memberProjects: environments.map((environmentId) => ({
    environmentId,
    workspaceRoot: "/work/" + key,
  })),
});
const state: UiState = {
  projectExpandedById: {},
  projectOrder: [],
  sidebarProjectScopeKeys: [],
  threadLastVisitedAtById: {},
  defaultAdvertisedEndpointKey: null,
  pullRequestMergeMethod: "merge",
  projectListFolders: [],
  projectListFolderByOrderKey: {},
  collapsedProjectListFolderIds: [],
  renamingProjectListFolderId: null,
};
const moved = (
  listed: ReturnType<typeof group>[],
  activeKey: string,
  overKey: string,
  unlisted: ReturnType<typeof group>[] = [],
) => {
  const move = planProjectGroupMove(listed, unlisted, activeKey, overKey);
  if (!move) return null;
  return reorderProjects(state, move.order, move.dragged, move.target).projectOrder.map((key) =>
    key.replace(/^.*\/work\//u, ""),
  );
};

describe("planProjectGroupMove", () => {
  it.each([
    { name: "moves down past the target", active: "a", over: "c", order: ["b", "c", "a"] },
    { name: "moves up before the target", active: "c", over: "a", order: ["c", "a", "b"] },
  ])("$name", ({ active, over, order }) => {
    expect(moved([group("a"), group("b"), group("c")], active, over)).toEqual(order);
  });

  it("keeps a move inside the pinned or unpinned section", () => {
    const listed = [group("p1", true), group("p2", true), group("a"), group("b")];
    expect(moved(listed, "b", "p1")).toEqual(["p1", "p2", "b", "a"]);
    expect(moved(listed, "p1", "b")).toEqual(["p2", "p1", "a", "b"]);
    expect(moved([group("p", true), group("a")], "a", "p")).toBeNull();
  });

  it("moves every environment of a grouped project and keeps unlisted projects", () => {
    const listed = [group("a", false, [local, vps]), group("b"), group("c")];
    expect(moved(listed, "a", "c", [group("archived")])).toEqual(["b", "c", "a", "a", "archived"]);
  });
});

describe("adjacentProjectGroupKey", () => {
  it("stops at the edge of the project's section", () => {
    const listed = [group("p", true), group("a"), group("b")];
    expect(adjacentProjectGroupKey(listed, "a", -1)).toBeNull();
    expect(adjacentProjectGroupKey(listed, "a", 1)).toBe("b");
    expect(adjacentProjectGroupKey(listed, "b", 1)).toBeNull();
    expect(adjacentProjectGroupKey(listed, "missing", 1)).toBeNull();
  });
});
