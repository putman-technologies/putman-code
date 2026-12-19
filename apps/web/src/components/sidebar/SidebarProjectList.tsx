import {
  closestCenter,
  DndContext,
  DragOverlay,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  type SortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuSource, EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  SquarePenIcon,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { cn, randomUUID } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { useUiStateStore, type ProjectListFolder } from "../../uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import {
  buildProjectListRows,
  folderDropId,
  folderIdFromDropId,
  isFolderSelected,
  projectGroupOrderKeys,
} from "./projectListFolders.logic";

interface SidebarProjectListProps {
  projects: readonly SidebarProjectSnapshot[];
  selectedKeys: readonly string[];
  onSelect: (keys: readonly string[]) => void;
  onToggle: (key: string) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onMove: (projectKey: string, overProjectKey: string) => void;
  showEnvironments: boolean;
  primaryEnvironmentId: EnvironmentId | null;
  machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
}

type SidebarProjectRowProps = Omit<SidebarProjectListProps, "projects" | "onMove"> & {
  project: SidebarProjectSnapshot;
  inFolder: boolean;
};

// useSensor compares options by identity, so they live outside render.
const PROJECT_POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 4 } };
const PROJECT_DRAG_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];
// Over a folder, which is no sortable row, the rows hold still and the folder lights up.
const projectListSortingStrategy: SortingStrategy = (args) =>
  args.overIndex < 0 ? null : verticalListSortingStrategy(args);

export function SidebarProjectList(props: SidebarProjectListProps) {
  const gt = useGT();
  const sensors = useSensors(useSensor(PointerSensor, PROJECT_POINTER_SENSOR_OPTIONS));
  // PutmanCode: folders group projects in this list. They are saved on this device.
  const folders = useUiStateStore((state) => state.projectListFolders);
  const folderByOrderKey = useUiStateStore((state) => state.projectListFolderByOrderKey);
  const collapsedFolderIds = useUiStateStore((state) => state.collapsedProjectListFolderIds);
  const renamingFolderId = useUiStateStore((state) => state.renamingProjectListFolderId);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  if (props.projects.length === 0) return null;
  const rows = buildProjectListRows({
    groups: props.projects,
    folders,
    folderByOrderKey,
    collapsedFolderIds,
  });
  const folderIdByProjectKey = new Map<string, string | null>();
  for (const row of rows) {
    if (row.kind === "project") folderIdByProjectKey.set(row.project.projectKey, row.folderId);
  }
  const moveToFolder = (projectKey: string, folderId: string | null) => {
    const group = props.projects.find((candidate) => candidate.projectKey === projectKey);
    if (group)
      useUiStateStore.getState().moveProjectsToFolder(projectGroupOrderKeys(group), folderId);
  };
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggingKey(null);
    if (!over || active.id === over.id) return;
    const activeKey = String(active.id);
    const folderId = folderIdFromDropId(String(over.id));
    if (folderId !== null) {
      moveToFolder(activeKey, folderId);
      return;
    }
    // A project dropped among another folder's projects joins that folder there.
    const overKey = String(over.id);
    const overFolderId = folderIdByProjectKey.get(overKey) ?? null;
    if ((folderIdByProjectKey.get(activeKey) ?? null) !== overFolderId) {
      moveToFolder(activeKey, overFolderId);
    }
    props.onMove(activeKey, overKey);
  };
  const draggingProject =
    draggingKey === null
      ? undefined
      : props.projects.find((project) => project.projectKey === draggingKey);
  const createFolder = () => {
    useUiStateStore
      .getState()
      .createProjectListFolder({ id: randomUUID(), name: gt`New folder` }, []);
  };

  return (
    <nav aria-label={gt`Projects`} className="mt-2 border-y border-sidebar-border py-2">
      <div className="mb-1 flex items-center gap-1 px-2">
        <h2 className="flex-1 text-xs font-semibold text-sidebar-muted-foreground">{gt`Projects`}</h2>
        <SidebarHeaderIconButton label={gt`New folder`} className="size-6" onClick={createFolder}>
          <FolderPlusIcon aria-hidden className="size-3.5 text-sidebar-muted-foreground" />
        </SidebarHeaderIconButton>
        <button
          type="button"
          aria-pressed={props.selectedKeys.length === 0}
          className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover aria-pressed:font-semibold aria-pressed:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => props.onSelect([])}
        >
          {gt`All projects`}
        </button>
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={PROJECT_DRAG_MODIFIERS}
        onDragStart={({ active }) => setDraggingKey(String(active.id))}
        onDragCancel={() => setDraggingKey(null)}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={rows.flatMap((row) => (row.kind === "project" ? [row.project.projectKey] : []))}
          strategy={projectListSortingStrategy}
        >
          <ul className="max-h-[32dvh] space-y-px overflow-y-auto overscroll-contain">
            {rows.map((row) =>
              row.kind === "folder" ? (
                <SidebarFolderRow
                  key={folderDropId(row.folder.id)}
                  folder={row.folder}
                  projects={row.projects}
                  collapsed={row.collapsed}
                  renaming={renamingFolderId === row.folder.id}
                  first={folders[0]?.id === row.folder.id}
                  last={folders.at(-1)?.id === row.folder.id}
                  selectedKeys={props.selectedKeys}
                  onSelect={props.onSelect}
                />
              ) : (
                <SidebarProjectRow
                  key={row.project.projectKey}
                  {...props}
                  project={row.project}
                  inFolder={row.folderId !== null}
                />
              ),
            )}
          </ul>
        </SortableContext>
        {/* The mobile sidebar slides in with a transform, which would offset a fixed overlay inside it. */}
        {createPortal(
          <DragOverlay className="pointer-events-none" dropAnimation={null} zIndex={100}>
            {draggingProject ? <ProjectDragPreview project={draggingProject} /> : null}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    </nav>
  );
}

function SidebarFolderRow(props: {
  folder: ProjectListFolder;
  projects: readonly SidebarProjectSnapshot[];
  collapsed: boolean;
  renaming: boolean;
  first: boolean;
  last: boolean;
  selectedKeys: readonly string[];
  onSelect: (keys: readonly string[]) => void;
}) {
  const gt = useGT();
  const { folder, projects, collapsed } = props;
  const { setNodeRef, isOver } = useDroppable({ id: folderDropId(folder.id) });
  const projectKeys = projects.map((project) => project.projectKey);
  const store = useUiStateStore.getState;
  const Icon = collapsed ? FolderIcon : FolderOpenIcon;
  const showMenu = (position: { x: number; y: number }, source: ContextMenuSource) => {
    const api = readLocalApi();
    if (!api) return;
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            { id: "rename", label: gt`Rename folder` },
            ...(props.first ? [] : [{ id: "move-up", label: gt`Move up` }]),
            ...(props.last ? [] : [{ id: "move-down", label: gt`Move down` }]),
            { id: "delete", label: gt`Delete folder`, destructive: true, separatorBefore: true },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure") return;
      switch (clicked.value) {
        case "rename":
          store().setRenamingProjectListFolderId(folder.id);
          return;
        case "move-up":
          store().moveProjectListFolder(folder.id, -1);
          return;
        case "move-down":
          store().moveProjectListFolder(folder.id, 1);
          return;
        case "delete":
          store().deleteProjectListFolder(folder.id);
          return;
      }
    })();
  };
  return (
    <li
      ref={setNodeRef}
      data-drop-target={isOver || undefined}
      className={cn("rounded-md", isOver && "bg-sidebar-row-hover ring-1 ring-inset ring-ring")}
    >
      <div className="flex items-center gap-0.5">
        {props.renaming ? (
          <FolderNameInput
            name={folder.name}
            onCommit={(name) => {
              store().renameProjectListFolder(folder.id, name);
              store().setRenamingProjectListFolderId(null);
            }}
            onCancel={() => store().setRenamingProjectListFolderId(null)}
          />
        ) : (
          <button
            type="button"
            aria-pressed={isFolderSelected(projects, props.selectedKeys)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-sidebar-foreground hover:bg-sidebar-row-hover aria-pressed:bg-sidebar-row-hover aria-pressed:font-semibold focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onContextMenu={(event) => {
              event.preventDefault();
              showMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
            }}
            onDoubleClick={() => store().setRenamingProjectListFolderId(folder.id)}
            onClick={(event) => {
              if (projectKeys.length === 0) return;
              if (!event.shiftKey) {
                props.onSelect(projectKeys);
                return;
              }
              // Shift adds the folder's projects to the selection, or takes them all out.
              const selected = new Set(props.selectedKeys);
              props.onSelect(
                projectKeys.every((key) => selected.has(key))
                  ? props.selectedKeys.filter((key) => !projectKeys.includes(key))
                  : [...props.selectedKeys, ...projectKeys.filter((key) => !selected.has(key))],
              );
            }}
          >
            <Icon aria-hidden className="size-4 shrink-0 text-sidebar-muted-foreground" />
            <span className="truncate" dir={textDirection(folder.name)}>
              {folder.name}
            </span>
            {collapsed && projects.length > 0 && (
              <span
                aria-hidden
                className="ms-auto text-xs text-sidebar-muted-foreground tabular-nums"
              >
                {projects.length}
              </span>
            )}
          </button>
        )}
        <SidebarHeaderIconButton
          label={
            collapsed
              ? gt`Expand ${{ folder: folder.name }}`
              : gt`Collapse ${{ folder: folder.name }}`
          }
          aria-expanded={!collapsed}
          onClick={() => store().setProjectListFolderCollapsed(folder.id, !collapsed)}
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 text-sidebar-muted-foreground transition-transform",
              collapsed && "-rotate-90",
            )}
          />
        </SidebarHeaderIconButton>
      </div>
      {!collapsed && projects.length === 0 && (
        <p className="ps-8 pb-1.5 text-xs text-sidebar-muted-foreground">{gt`Drag projects here`}</p>
      )}
    </li>
  );
}

// Mounted only while naming, so each edit starts from the saved name.
function FolderNameInput(props: {
  name: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(props.name);
  // Enter and Escape blur the input as it unmounts; that blur must not commit again.
  const settledRef = useRef(false);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      settledRef.current = true;
      props.onCommit(name);
    } else if (event.key === "Escape") {
      event.preventDefault();
      settledRef.current = true;
      props.onCancel();
    }
  };
  return (
    <input
      autoFocus
      value={name}
      dir="auto"
      aria-label={gt`Folder name`}
      onChange={(event) => setName(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        if (!settledRef.current) props.onCommit(name);
      }}
      className="mx-1 my-0.5 min-w-0 flex-1 rounded-sm bg-card px-1 py-1 text-sm text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground"
    />
  );
}

function SidebarProjectRow({ project, inFolder, ...props }: SidebarProjectRowProps) {
  const gt = useGT();
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: project.projectKey,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "opacity-40")}
    >
      <div className="group/project flex items-center gap-0.5">
        <button
          type="button"
          {...listeners}
          aria-pressed={props.selectedKeys.includes(project.projectKey)}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1.5 pe-2 text-left text-sm text-sidebar-foreground hover:bg-sidebar-row-hover aria-pressed:bg-sidebar-row-hover aria-pressed:font-semibold focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            inFolder ? "ps-8" : "ps-2",
          )}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onContextMenu(
              project,
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            );
          }}
          onClick={(event) => {
            if (event.shiftKey) props.onToggle(project.projectKey);
            else props.onSelect([project.projectKey]);
          }}
        >
          {/* The list scrolls, so with hundreds of projects only rows on screen load icons. */}
          <ProjectFavicon project={project} className="size-4 shrink-0" defer />
          <span className="truncate">{project.displayName}</span>
          {props.showEnvironments && (
            <ProjectEnvironmentBadge
              group={project}
              primaryEnvironmentId={props.primaryEnvironmentId}
              machineByEnvironmentId={props.machineByEnvironmentId}
            />
          )}
        </button>
        <span className="opacity-0 group-hover/project:opacity-100 group-focus-within/project:opacity-100 pointer-coarse:opacity-100">
          <SidebarHeaderIconButton
            label={gt`New thread in ${{ project: project.displayName }}`}
            onClick={() => props.onNewThread(project)}
          >
            <SquarePenIcon aria-hidden />
          </SidebarHeaderIconButton>
        </span>
      </div>
    </li>
  );
}

/** The row that follows the pointer while a project drags; its own row marks where it lands. */
function ProjectDragPreview(props: { project: SidebarProjectSnapshot }) {
  return (
    <div className="flex cursor-grabbing items-center gap-2 rounded-md bg-sidebar px-2 py-1.5 text-sm text-sidebar-foreground shadow-md ring-1 ring-sidebar-border">
      <ProjectFavicon project={props.project} className="size-4 shrink-0" />
      <span className="truncate">{props.project.displayName}</span>
    </div>
  );
}
