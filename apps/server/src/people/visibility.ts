import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
  PersonId,
  PullRequestRefreshEvent,
  ServerProvider,
  ServerSettings,
  TerminalMetadataStreamEvent,
  UsageLimitSourceSnapshot,
} from "@t3tools/contracts";

import type { MemberView, ThreadOwner, ThreadView } from "./People.ts";

/** Passes for the owner, who sees every project. */
export const canSeeProject = (view: ThreadView, projectId: string) =>
  view === undefined ||
  view.personId === undefined ||
  (view.projectIds as ReadonlySet<string>).has(projectId);

const startedThread = (
  view: Exclude<ThreadView, undefined>,
  thread: Pick<ThreadOwner, "createdByPersonId">,
) =>
  thread.createdByPersonId === view.personId ||
  (view.personId === undefined &&
    thread.createdByPersonId !== undefined &&
    !view.members.has(thread.createdByPersonId));

/** A thread is private to whoever started it until they tag someone, the owner's and members' alike. */
export const canSeeThread = (view: ThreadView, thread: ThreadOwner) =>
  view === undefined ||
  (canSeeProject(view, thread.projectId) &&
    (startedThread(view, thread) ||
      (thread.tagRootId !== undefined && view.tagged.has(thread.tagRootId))));

/** People write only to threads they started; another person's would run on that person's sign-ins. */
export const canOperateThread = (view: ThreadView, thread: ThreadOwner) =>
  view === undefined || (canSeeProject(view, thread.projectId) && startedThread(view, thread));

/** Each row's tag root: itself, or for a subagent the thread it works for, however deep. */
export function tagRoots(
  rows: ReadonlyArray<{ readonly threadId: string; readonly subagentOf: string | null }>,
) {
  const parents = new Map(rows.map((row) => [row.threadId, row.subagentOf]));
  return (threadId: string): string => {
    const walked = new Set([threadId]);
    let root = threadId;
    for (
      let parent = parents.get(root);
      parent != null && !walked.has(parent);
      parent = parents.get(root)
    ) {
      walked.add(parent);
      root = parent;
    }
    return root;
  };
}

type VisibleThread = Pick<OrchestrationV2ThreadShell, "id" | "projectId" | "lineage"> & {
  readonly createdByPersonId?: PersonId | undefined;
};

const subagentOf = (thread: Pick<OrchestrationV2ThreadShell, "lineage">) =>
  thread.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;

/** A subagent shared by a tag is kept only beside the thread it works for. */
export const visibleThreads = <T extends VisibleThread>(
  view: ThreadView,
  threads: ReadonlyArray<T>,
  family: ReadonlyArray<VisibleThread> = threads,
): ReadonlyArray<T> => {
  if (view === undefined) return threads;
  const rootOf = tagRoots(
    family.map((thread) => ({ threadId: thread.id, subagentOf: subagentOf(thread) })),
  );
  return threads.filter((thread) =>
    canSeeThread(view, {
      projectId: thread.projectId,
      createdByPersonId: thread.createdByPersonId,
      tagRootId: rootOf(thread.id),
    }),
  );
};

/**
 * A pull request refresh as a member may see it: about their projects, naming no other, or
 * dropped. A refresh that names no project goes out without its scope, which refreshes everything.
 */
export function refreshEventForMember(
  view: MemberView,
  event: PullRequestRefreshEvent,
): PullRequestRefreshEvent | null {
  const { scope, ...rest } = event;
  if (scope === undefined) return event;
  const named = [scope.projectId, scope.reference?.projectId, ...(scope.projectIds ?? [])].filter(
    (projectId) => projectId !== undefined,
  );
  if (named.length === 0) return rest;
  const visible = named.filter((projectId) => canSeeProject(view, projectId));
  const [first] = visible;
  if (first === undefined) return null;
  return {
    ...rest,
    scope: {
      projectId:
        scope.projectId !== undefined && canSeeProject(view, scope.projectId)
          ? scope.projectId
          : first,
      ...(scope.projectIds === undefined
        ? {}
        : { projectIds: scope.projectIds.filter((projectId) => canSeeProject(view, projectId)) }),
      // The refreshed repository is a visible project's, so the member may know it.
      ...(scope.repositories === undefined ? {} : { repositories: scope.repositories }),
      ...(scope.reference !== undefined && canSeeProject(view, scope.reference.projectId)
        ? { reference: scope.reference }
        : {}),
    },
  };
}

export function filterShellSnapshot(
  view: ThreadView,
  snapshot: OrchestrationV2ShellSnapshot,
): OrchestrationV2ShellSnapshot {
  if (view === undefined) return snapshot;
  const family = [...snapshot.threads, ...snapshot.archivedThreads];
  return {
    ...snapshot,
    projects: snapshot.projects.filter((project) => canSeeProject(view, project.id)),
    threads: visibleThreads(view, snapshot.threads, family),
    archivedThreads: visibleThreads(view, snapshot.archivedThreads, family),
    ...(snapshot.olderSettled === undefined
      ? {}
      : {
          olderSettled: {
            ...snapshot.olderSettled,
            counts: snapshot.olderSettled.counts.filter((count) =>
              canSeeProject(view, count.projectId),
            ),
          },
        }),
  };
}

/**
 * Narrows one subscriber's shell stream to the projects and threads they see. A row they were shown
 * that leaves them (a moved thread) is sent as removed once; rows they never saw stay unmentioned.
 */
export function makeMemberShellFilter(view: ThreadView) {
  const shown = new Set<string>();
  const tell = (id: string, visible: boolean) => {
    const wasShown = shown.has(id);
    if (visible) shown.add(id);
    else shown.delete(id);
    return visible || wasShown;
  };
  return (item: OrchestrationV2ShellStreamItem): OrchestrationV2ShellStreamItem | undefined => {
    switch (item.kind) {
      case "snapshot": {
        const snapshot = filterShellSnapshot(view, item.snapshot);
        if (item.resolvedRepositoryIdentityRoots === undefined) {
          shown.clear();
          for (const project of snapshot.projects) shown.add(`project:${project.id}`);
          for (const thread of snapshot.threads) shown.add(thread.id);
          return { ...item, snapshot };
        }
        const roots = new Set(snapshot.projects.map((project) => project.workspaceRoot));
        const resolvedRepositoryIdentityRoots = item.resolvedRepositoryIdentityRoots.filter(
          (root) => roots.has(root),
        );
        return resolvedRepositoryIdentityRoots.length === 0 && snapshot.projects.length === 0
          ? undefined
          : { ...item, snapshot, resolvedRepositoryIdentityRoots };
      }
      case "project.updated": {
        const visible = canSeeProject(view, item.project.id);
        if (!tell(`project:${item.project.id}`, visible)) return undefined;
        return visible
          ? item
          : { kind: "project.removed", sequence: item.sequence, projectId: item.project.id };
      }
      case "project.removed":
        shown.delete(`project:${item.projectId}`);
        return item;
      case "thread.updated": {
        const { id, projectId, createdByPersonId } = item.thread;
        const parentId = subagentOf(item.thread);
        // A subagent goes with the thread it works for, which its viewer was shown first.
        const visible =
          parentId !== null && shown.has(parentId)
            ? canSeeProject(view, projectId)
            : canSeeThread(view, { projectId, createdByPersonId, tagRootId: parentId ?? id });
        if (!tell(item.thread.id, visible)) return undefined;
        return visible
          ? item
          : {
              kind: "thread.removed",
              sequence: item.sequence,
              location: item.location,
              threadId: item.thread.id,
            };
      }
      case "thread.removed":
        shown.delete(item.threadId);
        return item;
      default:
        return item;
    }
  };
}

/** Keeps the entries of a record keyed by project id whose project the member sees. */
export const visibleEntries = <K extends string, V>(
  view: MemberView,
  record: Readonly<Record<K, V>>,
): Record<K, V> =>
  Object.fromEntries(
    Object.entries<V>(record).filter(([projectId]) => canSeeProject(view, projectId)),
  ) as Record<K, V>;

/** Provider instances bound to the member: the rest sign in as the owner or someone else. */
export const providersForMember = <P extends { readonly instanceId: string }>(
  personId: PersonId,
  settings: Pick<ServerSettings, "providerInstances">,
  providers: ReadonlyArray<P>,
): ReadonlyArray<P> =>
  providers.filter(
    (provider) =>
      (settings.providerInstances as Readonly<Record<string, { readonly personId?: PersonId }>>)[
        provider.instanceId
      ]?.personId === personId,
  );

/**
 * The usage-limit sources behind a member's own provider instances: a hub one of them signs in
 * through, and the quota accounts an HTTP source names for one of them. The rest are other people's.
 */
export const usageLimitSourcesForMember = (
  memberProviders: ReadonlyArray<Pick<ServerProvider, "instanceId" | "auth">>,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
): ReadonlyArray<UsageLimitSourceSnapshot> => {
  const endpoints = new Set(memberProviders.map((provider) => provider.auth.endpoint));
  const instanceIds = new Set<string>(memberProviders.map((provider) => provider.instanceId));
  return sources.flatMap((source) => {
    if (source.kind === "cliproxy") {
      return source.origin !== undefined && endpoints.has(source.origin) ? [source] : [];
    }
    const quotaAccounts = (source.quotaAccounts ?? []).filter(
      (account) =>
        account.providerInstanceId !== undefined && instanceIds.has(account.providerInstanceId),
    );
    return quotaAccounts.length === 0 ? [] : [{ ...source, accounts: [], quotaAccounts }];
  });
};

/**
 * Narrows one subscriber's terminal metadata to the threads a member sees. A terminal they were
 * shown that leaves them is sent as removed once; terminals they never saw stay unmentioned.
 */
export function makeMemberTerminalFilter() {
  const shown = new Set<string>();
  const key = (threadId: string, terminalId: string) => `${threadId}\u0000${terminalId}`;
  return (
    event: TerminalMetadataStreamEvent,
    visibleThreadIds: ReadonlySet<string>,
  ): TerminalMetadataStreamEvent | undefined => {
    switch (event.type) {
      case "snapshot": {
        const terminals = event.terminals.filter((terminal) =>
          visibleThreadIds.has(terminal.threadId),
        );
        shown.clear();
        for (const terminal of terminals) shown.add(key(terminal.threadId, terminal.terminalId));
        return { ...event, terminals };
      }
      case "upsert": {
        const { threadId, terminalId } = event.terminal;
        if (visibleThreadIds.has(threadId)) {
          shown.add(key(threadId, terminalId));
          return event;
        }
        return shown.delete(key(threadId, terminalId))
          ? { type: "remove", threadId, terminalId }
          : undefined;
      }
      case "remove":
        return shown.delete(key(event.threadId, event.terminalId)) ? event : undefined;
    }
  };
}

/**
 * Environment MCP servers hold the owner's secrets, so a member sees none. Their agents run as the
 * owner's OS user, so the notes vault's folder is hidden from them too.
 */
export function settingsForMember(view: MemberView, settings: ServerSettings): ServerSettings {
  return {
    ...settings,
    projectAgentBrowserAccessOverrides: visibleEntries(
      view,
      settings.projectAgentBrowserAccessOverrides,
    ),
    projectScriptOverrides: visibleEntries(view, settings.projectScriptOverrides),
    projectAutoPullOverrides: visibleEntries(view, settings.projectAutoPullOverrides),
    projectSettingsOverrides: visibleEntries(view, settings.projectSettingsOverrides),
    providerInstances: Object.fromEntries(
      Object.entries(settings.providerInstances).filter(
        ([, instance]) => instance.personId === view.personId,
      ),
    ) as ServerSettings["providerInstances"],
    mcpServers: {},
    notesVaultPath: "",
  };
}
