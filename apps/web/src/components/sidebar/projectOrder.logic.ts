import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";

type OrderableProjectGroup = Pick<SidebarProjectSnapshot, "projectKey" | "pinned"> & {
  readonly memberProjects: ReadonlyArray<Parameters<typeof getProjectOrderKey>[0]>;
};

export interface ProjectGroupMove {
  readonly order: readonly string[];
  readonly dragged: readonly string[];
  readonly target: readonly string[];
}

const orderKeys = (group: OrderableProjectGroup) => group.memberProjects.map(getProjectOrderKey);

/**
 * Plans moving one listed project group onto another, as arguments for `reorderProjects`.
 * Pinned projects always list first, so a move stays inside its own pinned or unpinned section.
 * Unlisted (archived) groups keep their saved positions after the listed ones.
 */
export function planProjectGroupMove(
  listed: readonly OrderableProjectGroup[],
  unlisted: readonly OrderableProjectGroup[],
  activeKey: string,
  overKey: string,
): ProjectGroupMove | null {
  const active = listed.find((group) => group.projectKey === activeKey);
  const over = listed.find((group) => group.projectKey === overKey);
  if (!active || !over || active === over) return null;
  const section = listed.filter((group) => group.pinned === active.pinned);
  const target =
    over.pinned === active.pinned ? over : active.pinned ? section.at(-1)! : section[0]!;
  if (target === active) return null;
  return {
    order: [...listed, ...unlisted].flatMap(orderKeys),
    dragged: orderKeys(active),
    target: orderKeys(target),
  };
}

/** The group a one-step move passes, or null at the edge of the project's section. */
export function adjacentProjectGroupKey(
  listed: readonly OrderableProjectGroup[],
  projectKey: string,
  direction: -1 | 1,
): string | null {
  const index = listed.findIndex((group) => group.projectKey === projectKey);
  const neighbor = index < 0 ? undefined : listed[index + direction];
  return neighbor && neighbor.pinned === listed[index]!.pinned ? neighbor.projectKey : null;
}
