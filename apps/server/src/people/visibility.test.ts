import { describe, expect, it } from "@effect/vitest";
import type {
  OrchestrationProjectShell,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
  TerminalSummary,
  UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  PersonId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  UsageLimitSourceId,
} from "@t3tools/contracts";

import type { MemberView, ThreadView } from "./People.ts";
import {
  canOperateThread,
  filterShellSnapshot,
  makeMemberShellFilter,
  makeMemberTerminalFilter,
  providersForMember,
  refreshEventForMember,
  settingsForMember,
  usageLimitSourcesForMember,
  visibleThreads,
} from "./visibility.ts";

const sam = PersonId.make("sam");
const shared = ProjectId.make("shared");
const hidden = ProjectId.make("hidden");
const view: MemberView = { personId: sam, projectIds: new Set([shared]), tagged: new Set() };

const project = (id: ProjectId) =>
  ({ id, title: id, workspaceRoot: `/workspace/${id}` }) as unknown as OrchestrationProjectShell;
const thread = (id: string, projectId: ProjectId, overrides: object = { createdByPersonId: sam }) =>
  ({
    id: ThreadId.make(id),
    projectId,
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;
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

describe("private threads", () => {
  const removed = PersonId.make("removed");
  const subagentOf = (parentThreadId: string) => ({
    lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: "x" },
  });
  const threads = [
    thread("owners", shared, {}),
    thread("owners-tagged", shared, {}),
    thread("owners-tagged-child", shared, subagentOf("owners-tagged")),
    thread("owners-tagged-grandchild", shared, subagentOf("owners-tagged-child")),
    thread("owners-tagged-fork", shared, {
      lineage: {
        parentThreadId: "owners-tagged",
        relationshipToParent: "fork",
        rootThreadId: "owners-tagged",
      },
    }),
    thread("sams", shared),
    thread("sams-tagged", shared),
    thread("removeds", shared, { createdByPersonId: removed }),
    thread("unshared-tagged", hidden, {}),
  ];
  const ids = (viewer: ThreadView) => visibleThreads(viewer, threads).map((row) => row.id);

  it("shows a member their own threads and tagged ones with their subagents, not forks", () => {
    expect(ids({ ...view, tagged: new Set(["owners-tagged", "unshared-tagged"]) })).toEqual([
      "owners-tagged",
      "owners-tagged-child",
      "owners-tagged-grandchild",
      "sams",
      "sams-tagged",
    ]);
  });

  it("shows the owner a member's thread only once tagged, or once the member is removed", () => {
    const owner = {
      personId: undefined,
      members: new Set([sam]),
      tagged: new Set(["sams-tagged"]),
    };
    expect(ids(owner)).toEqual(threads.map((row) => row.id).filter((id) => id !== "sams"));
    expect(canOperateThread(owner, { projectId: shared, createdByPersonId: sam })).toBe(false);
    expect(canOperateThread(owner, { projectId: shared, createdByPersonId: removed })).toBe(true);
    expect(ids(undefined)).toHaveLength(threads.length);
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
    notesVaultPath: "/home/owner/vault",
  } as unknown as typeof DEFAULT_SERVER_SETTINGS;

  it("keeps shared projects' overrides and the member's own providers, and no MCP servers or vault", () => {
    const narrowed = settingsForMember(view, settings);
    expect(narrowed.projectAutoPullOverrides).toEqual({ [shared]: true });
    expect(narrowed.projectSettingsOverrides).toEqual({});
    expect(Object.keys(narrowed.providerInstances)).toEqual([own]);
    expect(narrowed.mcpServers).toEqual({});
    expect(narrowed.notesVaultPath).toBe("");
  });

  it("shows the member only the provider instances bound to them", () => {
    const providers = [{ instanceId: own }, { instanceId: owners }, { instanceId: "built-in" }];
    expect(providersForMember(sam, settings, providers)).toEqual([{ instanceId: own }]);
  });
});

describe("member terminals", () => {
  const terminal = (threadId: string) => ({ threadId, terminalId: "term" }) as TerminalSummary;
  const sees = (...threadIds: string[]) => new Set(threadIds);

  it("tells a member only about terminals they were shown", () => {
    const narrow = makeMemberTerminalFilter();
    expect(
      narrow({ type: "snapshot", terminals: [terminal("a"), terminal("b")] }, sees("a")),
    ).toEqual({ type: "snapshot", terminals: [terminal("a")] });
    expect(narrow({ type: "remove", threadId: "b", terminalId: "term" }, sees())).toBeUndefined();
    expect(narrow({ type: "upsert", terminal: terminal("b") }, sees())).toBeUndefined();
    // A shown terminal whose thread leaves the member is removed once, then stays unmentioned.
    expect(narrow({ type: "upsert", terminal: terminal("a") }, sees())).toEqual({
      type: "remove",
      threadId: "a",
      terminalId: "term",
    });
    expect(narrow({ type: "remove", threadId: "a", terminalId: "term" }, sees())).toBeUndefined();
    expect(narrow({ type: "upsert", terminal: terminal("a") }, sees("a"))).toEqual({
      type: "upsert",
      terminal: terminal("a"),
    });
    expect(narrow({ type: "remove", threadId: "a", terminalId: "term" }, sees())).toEqual({
      type: "remove",
      threadId: "a",
      terminalId: "term",
    });
  });
});

describe("member usage limits", () => {
  const source = (
    id: string,
    fields: Partial<UsageLimitSourceSnapshot> & Pick<UsageLimitSourceSnapshot, "kind">,
  ): UsageLimitSourceSnapshot => ({
    id: UsageLimitSourceId.make(id),
    label: id,
    checkedAt: "2026-12-28T00:00:00.000Z",
    accounts: [],
    ...fields,
  });
  const quota = (id: string, providerInstanceId?: ProviderInstanceId) => ({
    id,
    label: id,
    ...(providerInstanceId === undefined ? {} : { providerInstanceId }),
    windows: [],
  });

  it("shows a member only the hubs and quota accounts behind their own instances", () => {
    const own = ProviderInstanceId.make("codex-sam");
    const owners = ProviderInstanceId.make("codex");
    const samsHub = source("sams-hub", { kind: "cliproxy", origin: "https://sam.example" });
    const quotas = source("quotas", {
      kind: "http",
      quotaAccounts: [quota("sam", own), quota("owner", owners), quota("unnamed")],
    });
    const sources = [
      samsHub,
      source("owners-hub", { kind: "cliproxy", origin: "https://owner.example" }),
      source("hub-without-origin", { kind: "cliproxy" }),
      quotas,
      source("owners-quotas", { kind: "http", quotaAccounts: [quota("owner", owners)] }),
    ];
    const memberProviders = [
      { instanceId: own, auth: { status: "authenticated", endpoint: "https://sam.example" } },
      { instanceId: ProviderInstanceId.make("claude-sam"), auth: { status: "authenticated" } },
    ] as const;
    expect(usageLimitSourcesForMember(memberProviders, sources)).toEqual([
      samsHub,
      { ...quotas, quotaAccounts: [quota("sam", own)] },
    ]);
    expect(usageLimitSourcesForMember([], sources)).toEqual([]);
  });
});

describe("member pull request refreshes", () => {
  const repository = { host: "github.com", repository: "acme/web" };
  const reference = (projectId: ProjectId) => ({ projectId, repository: "acme/web", number: 7 });

  it("names only the member's projects, and drops a refresh about none of them", () => {
    expect(refreshEventForMember(view, { revision: 1 })).toEqual({ revision: 1 });
    expect(
      refreshEventForMember(view, {
        revision: 2,
        scope: { projectId: hidden, projectIds: [hidden], reference: reference(hidden) },
      }),
    ).toBeNull();
    expect(
      refreshEventForMember(view, {
        revision: 3,
        scope: {
          projectId: hidden,
          projectIds: [hidden, shared],
          repositories: [repository],
          reference: reference(hidden),
        },
      }),
    ).toEqual({
      revision: 3,
      scope: { projectId: shared, projectIds: [shared], repositories: [repository] },
    });
    expect(
      refreshEventForMember(view, { revision: 4, scope: { repositories: [repository] } }),
    ).toEqual({ revision: 4 });
  });
});
