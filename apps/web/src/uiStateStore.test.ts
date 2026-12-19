import { ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createProjectListFolder,
  deleteProjectListFolder,
  markThreadUnread,
  markThreadVisited,
  moveProjectListFolder,
  moveProjectsToFolder,
  parsePersistedState,
  PERSISTED_STATE_KEY,
  type PersistedUiState,
  persistState,
  type ProjectListFolder,
  renameProjectListFolder,
  reorderProjects,
  type UiState,
} from "./uiStateStore";

function makeUiState(overrides: Partial<UiState> = {}): UiState {
  return {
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
    ...overrides,
  };
}

describe("uiStateStore pure functions", () => {
  it("stores server timestamps without moving visit state backwards", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState();
    const visited = markThreadVisited(initialState, threadId, "2026-02-25T12:30:00.700Z");

    expect(visited.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:30:00.700Z");
    expect(markThreadVisited(visited, threadId, "2026-02-25T12:30:00.000Z")).toBe(visited);
    expect(markThreadVisited(visited, threadId, "not-a-date")).toBe(visited);
  });

  it("marks a completed thread unread using the server completion timestamp", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState({
      threadLastVisitedAtById: {
        [threadId]: "2026-02-25T12:35:00.000Z",
      },
    });

    const next = markThreadUnread(initialState, threadId, "2026-02-25T12:30:00.000Z");

    expect(next.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:29:59.999Z");
    expect(markThreadUnread(next, threadId, null)).toBe(next);
  });

  it("moves grouped project members together", () => {
    const keyALocal = "env-local:proj-a";
    const keyARemote = "env-remote:proj-a";
    const keyB = "env-local:proj-b";
    const keyC = "env-local:proj-c";
    const currentOrder = [keyALocal, keyARemote, keyB, keyC];

    const next = reorderProjects(makeUiState(), currentOrder, [keyALocal, keyARemote], [keyC]);

    expect(next.projectOrder).toEqual([keyB, keyC, keyALocal, keyARemote]);
  });
});

describe("parsePersistedState", () => {
  it("hydrates raw UI-owned state without server entities", () => {
    const parsed = parsePersistedState({
      projectExpandedById: {
        logical: false,
        invalid: "no" as unknown as boolean,
      },
      projectOrder: ["physical-b", "", "physical-a", "physical-b"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
        invalid: "not-a-date",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    expect(parsed).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      pullRequestMergeMethod: "merge",
      projectListFolders: [],
      projectListFolderByOrderKey: {},
      collapsedProjectListFolderIds: [],
      renamingProjectListFolderId: null,
    });
  });

  it("keeps only well-formed folders and memberships that name one", () => {
    const parsed = parsePersistedState({
      projectListFolders: [
        { id: "clients", name: "  Clients " },
        { id: "clients", name: "Duplicate" },
        { id: "", name: "No id" },
        { id: "blank", name: "   " },
        "not a folder",
      ] as unknown as ProjectListFolder[],
      projectListFolderByOrderKey: { "local:/a": "clients", "local:/b": "gone" },
      collapsedProjectListFolderIds: ["clients", "gone"],
    });

    expect(parsed.projectListFolders).toEqual([{ id: "clients", name: "Clients" }]);
    expect(parsed.projectListFolderByOrderKey).toEqual({ "local:/a": "clients" });
    expect(parsed.collapsedProjectListFolderIds).toEqual(["clients"]);
    expect(parsed.renamingProjectListFolderId).toBeNull();
  });
});

describe("project list folders", () => {
  const clients = { id: "clients", name: "Clients" };

  it("adds a folder with its projects at the end and starts naming it", () => {
    const first = createProjectListFolder(makeUiState(), { id: "work", name: "Work" }, []);
    const next = createProjectListFolder(first, clients, ["local:/a", "vps:/a"]);

    expect(next.projectListFolders.map((folder) => folder.id)).toEqual(["work", "clients"]);
    expect(next.projectListFolderByOrderKey).toEqual({
      "local:/a": "clients",
      "vps:/a": "clients",
    });
    expect(next.renamingProjectListFolderId).toBe("clients");
    expect(createProjectListFolder(next, clients, [])).toBe(next);
    expect(createProjectListFolder(next, { id: "empty", name: "  " }, [])).toBe(next);
  });

  it("renames a folder and keeps the old name for a blank one", () => {
    const state = createProjectListFolder(makeUiState(), clients, []);

    expect(renameProjectListFolder(state, "clients", " Agency ").projectListFolders).toEqual([
      { id: "clients", name: "Agency" },
    ]);
    expect(renameProjectListFolder(state, "clients", "   ")).toBe(state);
    expect(renameProjectListFolder(state, "missing", "Agency")).toBe(state);
  });

  it("moves projects in, between and out of folders", () => {
    const work = { id: "work", name: "Work" };
    const state = createProjectListFolder(
      createProjectListFolder(makeUiState(), clients, ["local:/a"]),
      work,
      [],
    );

    const moved = moveProjectsToFolder(state, ["local:/a", "local:/b"], "work");
    expect(moved.projectListFolderByOrderKey).toEqual({ "local:/a": "work", "local:/b": "work" });
    expect(moveProjectsToFolder(moved, ["local:/a"], null).projectListFolderByOrderKey).toEqual({
      "local:/b": "work",
    });
    expect(moveProjectsToFolder(moved, ["local:/a"], "work")).toBe(moved);
    expect(moveProjectsToFolder(moved, ["local:/a"], "missing")).toBe(moved);
  });

  it("deletes a folder without losing its projects' other state", () => {
    const state = {
      ...createProjectListFolder(makeUiState({ projectOrder: ["local:/a"] }), clients, [
        "local:/a",
      ]),
      collapsedProjectListFolderIds: ["clients"],
    };

    const next = deleteProjectListFolder(state, "clients");

    expect(next.projectListFolders).toEqual([]);
    expect(next.projectListFolderByOrderKey).toEqual({});
    expect(next.collapsedProjectListFolderIds).toEqual([]);
    expect(next.renamingProjectListFolderId).toBeNull();
    expect(next.projectOrder).toEqual(["local:/a"]);
  });

  it("moves a folder one step and stops at either end", () => {
    const state = createProjectListFolder(
      createProjectListFolder(makeUiState(), clients, []),
      { id: "work", name: "Work" },
      [],
    );

    expect(
      moveProjectListFolder(state, "work", -1).projectListFolders.map((folder) => folder.id),
    ).toEqual(["work", "clients"]);
    expect(moveProjectListFolder(state, "clients", -1)).toBe(state);
    expect(moveProjectListFolder(state, "work", 1)).toBe(state);
  });
});

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => {
      store.clear();
    },
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("uiStateStore persistence", () => {
  let localStorageStub: Storage;

  beforeEach(() => {
    localStorageStub = createLocalStorageStub();
    vi.stubGlobal("window", { localStorage: localStorageStub });
    vi.stubGlobal("localStorage", localStorageStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists raw UI preferences including thread visit markers", () => {
    const state = makeUiState({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    persistState(state);

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;
    expect(persisted).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      sidebarProjectScopeKey: null,
      pullRequestMergeMethod: "merge",
      projectListFolders: [],
      projectListFolderByOrderKey: {},
      collapsedProjectListFolderIds: [],
    });
    expect(parsePersistedState(persisted)).toEqual({
      ...state,
    });
  });

  it("saves folders but not a name being edited", () => {
    const state = makeUiState({
      projectListFolders: [{ id: "clients", name: "Clients" }],
      projectListFolderByOrderKey: { "local:/a": "clients" },
      collapsedProjectListFolderIds: ["clients"],
      renamingProjectListFolderId: "clients",
    });

    persistState(state);

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState & { renamingProjectListFolderId?: unknown };
    expect(persisted.renamingProjectListFolderId).toBeUndefined();
    expect(parsePersistedState(persisted)).toEqual({
      ...state,
      renamingProjectListFolderId: null,
    });
  });
});
