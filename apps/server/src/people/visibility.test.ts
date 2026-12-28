import { describe, expect, it } from "@effect/vitest";
import type {
  OrchestrationProjectShell,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  PersonId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";

import type { MemberView } from "./People.ts";
import {
  canOperateThread,
  filterShellSnapshot,
  makeMemberShellFilter,
  providersForMember,
  settingsForMember,
} from "./visibility.ts";

const sam = PersonId.make("sam");
const shared = ProjectId.make("shared");
const hidden = ProjectId.make("hidden");
const view: MemberView = { personId: sam, projectIds: new Set([shared]) };

const project = (id: ProjectId) =>
  ({ id, title: id, workspaceRoot: `/workspace/${id}` }) as unknown as OrchestrationProjectShell;
const thread = (id: string, projectId: ProjectId) =>
  ({ id: ThreadId.make(id), projectId, archivedAt: null }) as unknown as OrchestrationV2ThreadShell;
const snapshot = (overrides: Partial<OrchestrationV2ShellSnapshot>) =>
  ({
    schemaVersion: 1,
    snapshotSequence: 7,
    projects: [project(shared), project(hidden)],
    threads: [thread("a", shared), thread("b", hidden)],
    archivedThreads: [thread("c", hidden)],
    ...overrides,
  }) as OrchestrationV2ShellSnapshot;

describe("member shell filter", () => {
  it("keeps only shared projects, their threads and their older settled counts", () => {
    const filtered = filterShellSnapshot(
      view,
      snapshot({
        olderSettled: {
          before: "2026-12-01T00:00:00.000Z",
          counts: [
            { projectId: shared, count: 2 },
            { projectId: hidden, count: 5 },
          ],
        },
      } as unknown as Partial<OrchestrationV2ShellSnapshot>),
    );
    expect(filtered.projects.map((row) => row.id)).toEqual([shared]);
    expect(filtered.threads.map((row) => row.id)).toEqual(["a"]);
    expect(filtered.archivedThreads).toEqual([]);
    expect(filtered.olderSettled?.counts).toEqual([{ projectId: shared, count: 2 }]);
  });

  it("removes a row once when it leaves the member's projects, then drops its updates", () => {
    const narrow = makeMemberShellFilter(view);
    narrow({ kind: "snapshot", snapshot: snapshot({}) });
    const moved = (
      sequence: number,
      projectId: ProjectId,
      threadId = "a",
    ): OrchestrationV2ShellStreamItem => ({
      kind: "thread.updated",
      sequence,
      location: "active",
      thread: thread(threadId, projectId),
    });

    expect(narrow(moved(8, shared))).toEqual(moved(8, shared));
    expect(narrow(moved(9, hidden))).toEqual({
      kind: "thread.removed",
      sequence: 9,
      location: "active",
      threadId: "a",
    });
    expect(narrow(moved(10, hidden))).toBeUndefined();
    expect(narrow(moved(11, shared))).toEqual(moved(11, shared));
    // A thread the member never saw stays unknown to them.
    expect(narrow(moved(12, hidden, "b"))).toBeUndefined();
    expect(
      narrow({ kind: "project.updated", sequence: 13, project: project(hidden) }),
    ).toBeUndefined();
    expect(narrow({ kind: "project.updated", sequence: 14, project: project(shared) })).toEqual({
      kind: "project.updated",
      sequence: 14,
      project: project(shared),
    });
    expect(narrow({ kind: "snapshot-required" })).toEqual({ kind: "snapshot-required" });
  });

  it("sends enrichment only for shared projects' folders", () => {
    const narrow = makeMemberShellFilter(view);
    const enrichment = (projects: ReadonlyArray<OrchestrationProjectShell>, roots: string[]) =>
      ({
        kind: "snapshot",
        snapshot: snapshot({ projects, threads: [], archivedThreads: [] }),
        resolvedRepositoryIdentityRoots: roots,
      }) as const;
    expect(narrow(enrichment([project(hidden)], ["/workspace/hidden"]))).toBeUndefined();
    expect(
      narrow(
        enrichment([project(shared), project(hidden)], ["/workspace/shared", "/workspace/hidden"]),
      ),
    ).toMatchObject({
      snapshot: { projects: [project(shared)] },
      resolvedRepositoryIdentityRoots: ["/workspace/shared"],
    });
  });
});

describe("member writes", () => {
  it("lets a member write only to threads they started in a shared project", () => {
    expect(canOperateThread(undefined, { projectId: hidden })).toBe(true);
    expect(canOperateThread(view, { projectId: shared, createdByPersonId: sam })).toBe(true);
    expect(canOperateThread(view, { projectId: shared })).toBe(false);
    expect(canOperateThread(view, { projectId: hidden, createdByPersonId: sam })).toBe(false);
  });
});

describe("member settings", () => {
  const own = ProviderInstanceId.make("codex-sam");
  const owners = ProviderInstanceId.make("codex");
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    projectAutoPullOverrides: { [shared]: true, [hidden]: false },
    projectSettingsOverrides: { [hidden]: {} },
    providerInstances: {
      [own]: { driver: ProviderDriverKind.make("codex"), personId: sam },
      [owners]: { driver: ProviderDriverKind.make("codex") },
    },
    mcpServers: { private: { command: "secret-tool" } },
  } as unknown as typeof DEFAULT_SERVER_SETTINGS;

  it("keeps shared projects' overrides and the member's own providers, and no MCP servers", () => {
    const narrowed = settingsForMember(view, settings);
    expect(narrowed.projectAutoPullOverrides).toEqual({ [shared]: true });
    expect(narrowed.projectSettingsOverrides).toEqual({});
    expect(Object.keys(narrowed.providerInstances)).toEqual([own]);
    expect(narrowed.mcpServers).toEqual({});
  });

  it("shows the member only the provider instances bound to them", () => {
    const providers = [{ instanceId: own }, { instanceId: owners }, { instanceId: "built-in" }];
    expect(providersForMember(sam, settings, providers)).toEqual([{ instanceId: own }]);
  });
});
