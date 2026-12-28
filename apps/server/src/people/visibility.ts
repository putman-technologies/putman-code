import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
  PersonId,
  ServerSettings,
} from "@t3tools/contracts";

import type { MemberView, ThreadOwner } from "./People.ts";

/** Each check passes for the owner, who has no view. */
export const canSeeProject = (view: MemberView | undefined, projectId: string) =>
  view === undefined || (view.projectIds as ReadonlySet<string>).has(projectId);

export const canSeeThread = (
  view: MemberView | undefined,
  thread: Pick<ThreadOwner, "projectId">,
) => canSeeProject(view, thread.projectId);

/** A member writes only to threads they started; another person's would run on that person's sign-ins. */
export const canOperateThread = (view: MemberView | undefined, thread: ThreadOwner) =>
  view === undefined ||
  (canSeeProject(view, thread.projectId) && thread.createdByPersonId === view.personId);

export const visibleThreads = <T extends Pick<OrchestrationV2ThreadShell, "projectId">>(
  view: MemberView | undefined,
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> =>
  view === undefined ? threads : threads.filter((thread) => canSeeThread(view, thread));

export function filterShellSnapshot(
  view: MemberView,
  snapshot: OrchestrationV2ShellSnapshot,
): OrchestrationV2ShellSnapshot {
  return {
    ...snapshot,
    projects: snapshot.projects.filter((project) => canSeeProject(view, project.id)),
    threads: visibleThreads(view, snapshot.threads),
    archivedThreads: visibleThreads(view, snapshot.archivedThreads),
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
 * Narrows one subscriber's shell stream to a member's projects. A row the member was shown that
 * leaves them (a moved thread) is sent as removed once; rows they never saw stay unmentioned.
 */
export function makeMemberShellFilter(view: MemberView) {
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
        const visible = canSeeThread(view, item.thread);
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

/** Environment MCP servers hold the owner's secrets, so a member sees none. */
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
  };
}
