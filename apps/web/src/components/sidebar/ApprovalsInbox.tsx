import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { canActInThread, type EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  openHelpRequests,
  type EnvironmentId,
  type HelpEntry,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  HandIcon,
  MessageCircleQuestionIcon,
  ShieldCheckIcon,
  ShieldQuestionIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";

import { textDirection } from "~/textDirection";
import { useProjects } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { helpByEnvironmentAtom } from "../../state/help";
import { peopleByEnvironmentAtom } from "../../state/people";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarMenuButton } from "../ui/sidebar";
import {
  threadNeedsViewer,
  threadRequestKinds,
  viewerAnswersHelp,
  type ApprovalsInboxKind,
} from "./approvalsInbox.logic";
import { SidebarCountBadge } from "./SidebarCountBadge";

export interface ApprovalsInboxItem {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly kinds: readonly ApprovalsInboxKind[];
}

interface ViewerThreads {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly peopleByEnvironment: ReadonlyMap<EnvironmentId, EnvironmentPeople>;
  /** Threads whose open help tag waits on this viewer, by environment. */
  readonly openHelp: ReadonlyMap<EnvironmentId, ReadonlySet<string>>;
}

function openHelpThreadIds(
  helpByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<HelpEntry>>,
  peopleByEnvironment: ReadonlyMap<EnvironmentId, EnvironmentPeople>,
): ReadonlyMap<EnvironmentId, ReadonlySet<string>> {
  const open = new Map<EnvironmentId, ReadonlySet<string>>();
  for (const [environmentId, entries] of helpByEnvironment) {
    if (!viewerAnswersHelp(peopleByEnvironment.get(environmentId) ?? null)) continue;
    open.set(environmentId, new Set(openHelpRequests(entries).map((entry) => entry.threadId)));
  }
  return open;
}

// Live shells, so an open clears the unread count at once; subagents count through their parent.
const viewerThreadsAtom = Atom.make((get): ViewerThreads => {
  const peopleByEnvironment = get(peopleByEnvironmentAtom);
  return {
    threads: filterVisibleThreadListThreads(get(environmentThreadShells.visibleThreadShellsAtom), {
      delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
    }),
    peopleByEnvironment,
    openHelp: openHelpThreadIds(get(helpByEnvironmentAtom), peopleByEnvironment),
  };
}).pipe(Atom.withLabel("approvals-inbox:viewer-threads"));

function sameItems(
  previous: readonly ApprovalsInboxItem[],
  next: readonly ApprovalsInboxItem[],
): boolean {
  return (
    previous.length === next.length &&
    previous.every((item, index) => {
      const other = next[index]!;
      return (
        item.environmentId === other.environmentId &&
        item.threadId === other.threadId &&
        item.projectId === other.projectId &&
        item.title === other.title &&
        item.kinds.join() === other.kinds.join()
      );
    })
  );
}

/** Threads holding an approval, a question, a guest message or a help tag for the viewer. */
const approvalsInboxAtom = Atom.make((get): readonly ApprovalsInboxItem[] => {
  const { threads, peopleByEnvironment, openHelp } = get(viewerThreadsAtom);
  const waiting = threads.flatMap((thread) => {
    // A request in a thread the viewer cannot act in is someone else's to answer.
    if (!canActInThread(thread, peopleByEnvironment.get(thread.environmentId) ?? null)) return [];
    const kinds = threadRequestKinds(
      thread,
      openHelp.get(thread.environmentId)?.has(thread.id) ?? false,
    );
    return kinds.length === 0 ? [] : [{ thread, kinds }];
  });
  waiting.sort(
    (left, right) =>
      Date.parse(resolveThreadActivityTimestamp(right.thread) ?? "") -
        Date.parse(resolveThreadActivityTimestamp(left.thread) ?? "") || 0,
  );
  return waiting.map(({ thread, kinds }) => ({
    environmentId: thread.environmentId,
    threadId: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    kinds,
  }));
}).pipe(Atom.withEquality(sameItems), Atom.withLabel("approvals-inbox"));

function sameCounts(previous: ReadonlyMap<string, number>, next: ReadonlyMap<string, number>) {
  if (previous.size !== next.size) return false;
  for (const [key, count] of next) if (previous.get(key) !== count) return false;
  return true;
}

/** Threads that need the viewer (see `threadNeedsViewer`), by `${environmentId}:${projectId}`. */
const projectAttentionCountsAtom = Atom.make((get): ReadonlyMap<string, number> => {
  const { threads, peopleByEnvironment, openHelp } = get(viewerThreadsAtom);
  const now = new Date().toISOString();
  const counts = new Map<string, number>();
  for (const thread of threads) {
    const needsViewer = threadNeedsViewer(thread, {
      people: peopleByEnvironment.get(thread.environmentId) ?? null,
      helpOpen: openHelp.get(thread.environmentId)?.has(thread.id) ?? false,
      now,
    });
    if (!needsViewer) continue;
    const key = `${thread.environmentId}:${thread.projectId}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}).pipe(Atom.withEquality(sameCounts), Atom.withLabel("approvals-inbox:project-attention"));

/** What waits on the user across every connected environment, newest first. */
export function useApprovalsInbox(): {
  readonly items: readonly ApprovalsInboxItem[];
  readonly count: number;
} {
  const items = useAtomValue(approvalsInboxAtom);
  return { items, count: items.length };
}

/** Threads that need the user, by `${environmentId}:${projectId}`; the workspace tiles sum them. */
export function useProjectAttentionCounts(): ReadonlyMap<string, number> {
  return useAtomValue(projectAttentionCountsAtom);
}

const KIND_ICONS: Record<ApprovalsInboxKind, LucideIcon> = {
  approval: ShieldQuestionIcon,
  question: MessageCircleQuestionIcon,
  guest: UserRoundIcon,
  help: HandIcon,
};

/**
 * The Approvals control: a count of threads waiting on the user that opens a list of them.
 * `row` sits in the sidebar's navigation; `pill` fits a header.
 */
export function ApprovalsInboxButton({
  variant,
  onNavigate,
}: {
  readonly variant: "row" | "pill";
  /** Runs before a listed thread opens, such as closing the mobile sidebar. */
  readonly onNavigate?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { items, count } = useApprovalsInbox();
  const label = gt`Approvals`;
  const accessibleLabel =
    count > 0 ? gt`Approvals, ${{ count }} waiting on you` : gt`Approvals, nothing waiting`;
  return (
    <Menu>
      <MenuTrigger
        aria-label={accessibleLabel}
        render={
          variant === "row" ? <SidebarMenuButton /> : <Button variant="secondary" size="xs" />
        }
      >
        {variant === "row" ? (
          <>
            <ShieldCheckIcon strokeWidth={1.7} />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <SidebarCountBadge count={count} />
          </>
        ) : (
          <>
            <ShieldCheckIcon />
            {label}
            <SidebarCountBadge count={count} />
          </>
        )}
      </MenuTrigger>
      <MenuPopup
        align={variant === "row" ? "start" : "end"}
        side={variant === "row" ? "right" : "bottom"}
        className="w-80"
      >
        <ApprovalsInboxList items={items} onNavigate={onNavigate} />
      </MenuPopup>
    </Menu>
  );
}

// Mounted only while the menu is open, so project and machine names are read only then.
function ApprovalsInboxList({
  items,
  onNavigate,
}: {
  readonly items: readonly ApprovalsInboxItem[];
  readonly onNavigate: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const kindLabel = (kind: ApprovalsInboxKind) =>
    kind === "approval"
      ? gt({ context: "a thread waits on the user for" })`Approval`
      : kind === "question"
        ? gt({ context: "a thread waits on the user for" })`Question`
        : kind === "guest"
          ? gt({ context: "a thread waits on the user for" })`Guest message`
          : gt({ context: "a thread waits on the user for" })`Help request`;
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1 px-3 py-5 text-center">
        <ShieldCheckIcon aria-hidden className="size-5 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">{gt`Nothing is waiting on you`}</p>
        <p className="text-xs text-muted-foreground">
          {gt`Approvals, questions and help requests from your chats show up here.`}
        </p>
      </div>
    );
  }
  const projectTitle = (item: ApprovalsInboxItem) =>
    projects.find(
      (project) => project.environmentId === item.environmentId && project.id === item.projectId,
    )?.title ?? null;
  const environmentLabel = (environmentId: EnvironmentId) =>
    environments.length > 1
      ? (environments.find((environment) => environment.environmentId === environmentId)?.label ??
        null)
      : null;
  return (
    <MenuGroup>
      <MenuGroupLabel>{gt`Waiting on you`}</MenuGroupLabel>
      {items.map((item) => {
        const [first] = item.kinds;
        const Icon = KIND_ICONS[first ?? "approval"];
        const details = [
          item.kinds.map(kindLabel).join(", "),
          projectTitle(item),
          environmentLabel(item.environmentId),
        ].filter((detail): detail is string => detail !== null);
        return (
          <MenuItem
            key={`${item.environmentId}:${item.threadId}`}
            className="items-start"
            onClick={() => {
              onNavigate?.();
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(item.environmentId, item.threadId)),
              });
            }}
          >
            <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-medium" dir={textDirection(item.title)}>
                {item.title}
              </span>
              <span className="truncate text-xs text-muted-foreground">{details.join(" · ")}</span>
            </span>
          </MenuItem>
        );
      })}
    </MenuGroup>
  );
}
