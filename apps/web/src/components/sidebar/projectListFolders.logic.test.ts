import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildProjectListRows,
  folderDropId,
  folderIdFromDropId,
  isFolderSelected,
  projectGroupFolderId,
  projectGroupOrderKeys,
  splitProjectTiles,
} from "./projectListFolders.logic";

const local = EnvironmentId.make("local");
const vps = EnvironmentId.make("vps");
const group = (key: string, environments = [local]) => ({
  projectKey: key,
  memberProjects: environments.map((environmentId) => ({
    environmentId,
    workspaceRoot: "/work/" + key,
  })),
});
const orderKeyOf = (key: string) => projectGroupOrderKeys(group(key))[0]!;
const clients = { id: "clients", name: "Clients" };
const work = { id: "work", name: "Work" };
const layout = (rows: ReturnType<typeof buildProjectListRows<ReturnType<typeof group>>>) =>
  rows.map((row) =>
    row.kind === "folder"
      ? `[${row.folder.name}${row.collapsed ? " +" : ""}] ${row.projects.length}`
      : `${row.folderId ? "  " : ""}${row.project.projectKey}`,
  );

describe("buildProjectListRows", () => {
  it("lists folders in folder order with their projects, then the rest in list order", () => {
    const rows = buildProjectListRows({
      groups: [group("a"), group("b"), group("c"), group("d")],
      folders: [work, clients],
      folderByOrderKey: { [orderKeyOf("d")]: "clients", [orderKeyOf("b")]: "clients" },
      collapsedFolderIds: [],
    });

    expect(layout(rows)).toEqual(["[Work] 0", "[Clients] 2", "  b", "  d", "a", "c"]);
  });

  it("hides a collapsed folder's projects but still counts them", () => {
    const rows = buildProjectListRows({
      groups: [group("a"), group("b")],
      folders: [clients],
      folderByOrderKey: { [orderKeyOf("a")]: "clients" },
      collapsedFolderIds: ["clients"],
    });

    expect(layout(rows)).toEqual(["[Clients +] 1", "b"]);
  });

  it("treats a membership naming a deleted folder as no folder", () => {
    const rows = buildProjectListRows({
      groups: [group("a")],
      folders: [],
      folderByOrderKey: { [orderKeyOf("a")]: "gone" },
      collapsedFolderIds: [],
    });

    expect(layout(rows)).toEqual(["a"]);
  });
});

describe("projectGroupFolderId", () => {
  it("files a group spanning machines through any of its members", () => {
    const spanning = group("a", [local, vps]);
    const [, vpsKey] = projectGroupOrderKeys(spanning);

    expect(projectGroupFolderId(spanning, { [vpsKey!]: "clients" }, new Set(["clients"]))).toBe(
      "clients",
    );
    expect(projectGroupFolderId(spanning, {}, new Set(["clients"]))).toBeNull();
  });
});

describe("splitProjectTiles", () => {
  it("keeps every project on the row until one is pinned, then only pinned and filed ones", () => {
    const groups = [group("a"), group("b"), group("c")].map((g) => ({ ...g, pinned: false }));
    const keys = (list: readonly { projectKey: string }[] | null) =>
      list?.map((g) => g.projectKey) ?? null;
    const split = (pinnedKey: string | null) =>
      splitProjectTiles({
        groups: groups.map((g) => ({ ...g, pinned: g.projectKey === pinnedKey })),
        folders: [clients],
        folderByOrderKey: { [orderKeyOf("c")]: "clients" },
      });

    expect(keys(split(null).tiles)).toEqual(["a", "b", "c"]);
    expect(split(null).others).toBeNull();
    expect(keys(split("a").tiles)).toEqual(["a", "c"]);
    expect(keys(split("a").others)).toEqual(["b"]);
  });
});

describe("folder helpers", () => {
  it("keeps folder drop ids apart from project keys", () => {
    expect(folderIdFromDropId(folderDropId("clients"))).toBe("clients");
    expect(folderIdFromDropId("local:/work/a")).toBeNull();
  });

  it("calls a folder selected only when the selection is exactly its projects", () => {
    const projects = [group("a"), group("b")];

    expect(isFolderSelected(projects, ["b", "a"])).toBe(true);
    expect(isFolderSelected(projects, ["a"])).toBe(false);
    expect(isFolderSelected(projects, ["a", "b", "c"])).toBe(false);
    expect(isFolderSelected([], [])).toBe(false);
  });
});
