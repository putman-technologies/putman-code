import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { ProjectListFolder } from "../../uiStateStore";

type FolderableProjectGroup = Pick<SidebarProjectSnapshot, "projectKey"> & {
  readonly memberProjects: ReadonlyArray<Parameters<typeof getProjectOrderKey>[0]>;
};

export type ProjectListRow<G> =
  | {
      readonly kind: "folder";
      readonly folder: ProjectListFolder;
      readonly projects: readonly G[];
      readonly collapsed: boolean;
    }
  | { readonly kind: "project"; readonly project: G; readonly folderId: string | null };

/** The order keys that file a project group; grouped members move together. */
export function projectGroupOrderKeys(group: FolderableProjectGroup): string[] {
  return group.memberProjects.map(getProjectOrderKey);
}

/** The folder a project group is filed in: the first member that names a live folder. */
export function projectGroupFolderId(
  group: FolderableProjectGroup,
  folderByOrderKey: Readonly<Record<string, string>>,
  folderIds: ReadonlySet<string>,
): string | null {
  for (const member of group.memberProjects) {
    const folderId = folderByOrderKey[getProjectOrderKey(member)];
    if (folderId !== undefined && folderIds.has(folderId)) return folderId;
  }
  return null;
}

/**
 * Lays the Projects list out: each folder in folder order followed by its projects,
 * unless it is collapsed, then the projects in no folder. Projects keep the list's
 * own order everywhere, so pinned ones still lead inside a folder.
 */
export function buildProjectListRows<G extends FolderableProjectGroup>(input: {
  readonly groups: readonly G[];
  readonly folders: readonly ProjectListFolder[];
  readonly folderByOrderKey: Readonly<Record<string, string>>;
  readonly collapsedFolderIds: readonly string[];
}): ProjectListRow<G>[] {
  const folderIds = new Set(input.folders.map((folder) => folder.id));
  const filed = new Map<string, G[]>();
  const loose: G[] = [];
  for (const group of input.groups) {
    const folderId = projectGroupFolderId(group, input.folderByOrderKey, folderIds);
    if (folderId === null) loose.push(group);
    else filed.set(folderId, [...(filed.get(folderId) ?? []), group]);
  }
  const collapsed = new Set(input.collapsedFolderIds);
  const rows: ProjectListRow<G>[] = [];
  for (const folder of input.folders) {
    const projects = filed.get(folder.id) ?? [];
    const isCollapsed = collapsed.has(folder.id);
    rows.push({ kind: "folder", folder, projects, collapsed: isCollapsed });
    if (!isCollapsed) {
      for (const project of projects) rows.push({ kind: "project", project, folderId: folder.id });
    }
  }
  for (const project of loose) rows.push({ kind: "project", project, folderId: null });
  return rows;
}

/**
 * Splits projects between the tile row and the footer's More projects menu. Once any project is
 * pinned, the row keeps pinned projects and filed ones, which their folder tile holds, and the
 * rest go to the menu. With nothing pinned every project stays on the row and there is no menu.
 */
export function splitProjectTiles<
  G extends FolderableProjectGroup & { readonly pinned: boolean },
>(input: {
  readonly groups: readonly G[];
  readonly folders: readonly ProjectListFolder[];
  readonly folderByOrderKey: Readonly<Record<string, string>>;
}): { readonly tiles: readonly G[]; readonly others: readonly G[] | null } {
  if (!input.groups.some((group) => group.pinned)) return { tiles: input.groups, others: null };
  const folderIds = new Set(input.folders.map((folder) => folder.id));
  const tiles: G[] = [];
  const others: G[] = [];
  for (const group of input.groups) {
    const onRow =
      group.pinned || projectGroupFolderId(group, input.folderByOrderKey, folderIds) !== null;
    (onRow ? tiles : others).push(group);
  }
  return { tiles, others };
}

const FOLDER_DROP_PREFIX = "project-list-folder:";

/** The drag-and-drop id of a folder row, kept apart from project keys. */
export function folderDropId(folderId: string): string {
  return `${FOLDER_DROP_PREFIX}${folderId}`;
}

export function folderIdFromDropId(id: string): string | null {
  return id.startsWith(FOLDER_DROP_PREFIX) ? id.slice(FOLDER_DROP_PREFIX.length) : null;
}

/** True when the selection is exactly this folder's projects. */
export function isFolderSelected(
  projects: ReadonlyArray<Pick<SidebarProjectSnapshot, "projectKey">>,
  selectedKeys: readonly string[],
): boolean {
  if (projects.length === 0 || projects.length !== selectedKeys.length) return false;
  const selected = new Set(selectedKeys);
  return projects.every((project) => selected.has(project.projectKey));
}
