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
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import {
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
  type SortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuItem, ContextMenuSource } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FolderPlusIcon, LayoutGridIcon, PlusIcon } from "lucide-react";
import {
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { cn, randomUUID } from "../../lib/utils";
import { deriveProjectIdentity } from "../../projectIdentity";
import { projectIconColorClassName } from "../../projectIconColors";
import { textDirection } from "../../textDirection";
import { useUiStateStore, type ProjectListFolder } from "../../uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useProjectAttentionCounts } from "./ApprovalsInbox";
import {
  buildProjectListRows,
  folderDropId,
  folderIdFromDropId,
  isFolderSelected,
  projectGroupOrderKeys,
} from "./projectListFolders.logic";
import { SidebarCountBadge } from "./SidebarCountBadge";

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
  onMove: (projectKey: string, overProjectKey: string) => void;
  onOpenAddProject: () => void;
}

// useSensor compares options by identity, so they live outside render.
const PROJECT_POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 4 } };
const PROJECT_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor];
// Over a folder, which is no sortable tile, the tiles hold still and the folder lights up.
const tileSortingStrategy: SortingStrategy = (args) =>
  args.overIndex < 0 ? null : horizontalListSortingStrategy(args);
const REMOVE_FROM_FOLDER_ITEM_PREFIX = "remove-from-folder:";

/** Cmd, Ctrl and Shift add to the scope or take out of it instead of replacing it. */
const togglesScope = (event: ReactMouseEvent) => event.shiftKey || event.metaKey || event.ctrlKey;

const attentionCount = (
  project: SidebarProjectSnapshot,
  counts: ReadonlyMap<string, number>,
): number =>
  project.memberProjectRefs.reduce(
    (sum, ref) => sum + (counts.get(`${ref.environmentId}:${ref.projectId}`) ?? 0),
    0,
  );

/**
 * Stoke's workspace tiles: All, then each folder, then each project outside a folder, then the
 * add tile. A tile scopes the thread list, and its badge counts the threads in it that need the
 * user. The row scrolls sideways when it outgrows the sidebar.
 */
export function SidebarProjectList(props: SidebarProjectListProps) {
  const gt = useGT();
  const sensors = useSensors(useSensor(PointerSensor, PROJECT_POINTER_SENSOR_OPTIONS));
  // Folders are saved on this device.
  const folders = useUiStateStore((state) => state.projectListFolders);
  const folderByOrderKey = useUiStateStore((state) => state.projectListFolderByOrderKey);
  const renamingFolderId = useUiStateStore((state) => state.renamingProjectListFolderId);
  const counts = useProjectAttentionCounts();
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const addItemChosenRef = useRef(false);
  const rows = buildProjectListRows({
    groups: props.projects,
    folders,
    folderByOrderKey,
    // Projects in a folder are reached through its tile, so every folder lays out closed.
    collapsedFolderIds: folders.map((folder) => folder.id),
  });
  const looseProjectKeys = rows.flatMap((row) =>
    row.kind === "project" ? [row.project.projectKey] : [],
  );
  const renamingFolder = folders.find((folder) => folder.id === renamingFolderId) ?? null;
  let totalCount = 0;
  for (const count of counts.values()) totalCount += count;

  const createFolder = () => {
    useUiStateStore
      .getState()
      .createProjectListFolder({ id: randomUUID(), name: gt`New folder` }, []);
  };
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggingKey(null);
    if (!over || active.id === over.id) return;
    const activeKey = String(active.id);
    const folderId = folderIdFromDropId(String(over.id));
    if (folderId === null) {
      props.onMove(activeKey, String(over.id));
      return;
    }
    const group = props.projects.find((candidate) => candidate.projectKey === activeKey);
    if (group) {
      useUiStateStore.getState().moveProjectsToFolder(projectGroupOrderKeys(group), folderId);
    }
  };
  const draggingProject =
    draggingKey === null
      ? undefined
      : props.projects.find((project) => project.projectKey === draggingKey);
  // A mouse wheel only scrolls up and down, so it walks the row sideways while it overflows.
  const scrollSideways = (event: ReactWheelEvent<HTMLUListElement>) => {
    const list = event.currentTarget;
    if (event.deltaX !== 0 || list.scrollWidth <= list.clientWidth) return;
    list.scrollLeft += event.deltaY;
  };

  return (
    <nav aria-label={gt`Projects`} className="border-b border-sidebar-border pt-1 pb-2">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={PROJECT_DRAG_MODIFIERS}
        onDragStart={({ active }) => setDraggingKey(String(active.id))}
        onDragCancel={() => setDraggingKey(null)}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={looseProjectKeys} strategy={tileSortingStrategy}>
          {/* Inline-size containment keeps the row from widening the sidebar to fit every tile. */}
          <ul
            className="flex gap-0.5 overflow-x-auto overscroll-x-contain contain-inline-size [scrollbar-width:none]"
            onWheel={scrollSideways}
          >
            <li className="shrink-0">
              <ScopeTile
                label={gt({ context: "every project" })`All`}
                accessibleLabel={gt`All projects`}
                count={totalCount}
                pressed={props.selectedKeys.length === 0}
                onClick={() => props.onSelect([])}
              >
                <LayoutGridIcon aria-hidden strokeWidth={1.8} className="size-4.5" />
              </ScopeTile>
            </li>
            {rows.map((row) =>
              row.kind === "folder" ? (
                <FolderTile
                  key={folderDropId(row.folder.id)}
                  folder={row.folder}
                  projects={row.projects}
                  count={row.projects.reduce(
                    (sum, project) => sum + attentionCount(project, counts),
                    0,
                  )}
                  first={folders[0]?.id === row.folder.id}
                  last={folders.at(-1)?.id === row.folder.id}
                  selectedKeys={props.selectedKeys}
                  onSelect={props.onSelect}
                />
              ) : (
                <ProjectTile
                  key={row.project.projectKey}
                  project={row.project}
                  count={attentionCount(row.project, counts)}
                  pressed={props.selectedKeys.includes(row.project.projectKey)}
                  onSelect={props.onSelect}
                  onToggle={props.onToggle}
                  onContextMenu={props.onContextMenu}
                />
              ),
            )}
            <li className="shrink-0">
              <Menu
                onOpenChange={(open) => {
                  if (open) addItemChosenRef.current = false;
                }}
              >
                <MenuTrigger
                  aria-label={gt`Add a project or folder`}
                  render={<TileButton label={gt({ context: "add a project or folder" })`New`} />}
                >
                  <PlusIcon aria-hidden strokeWidth={1.8} className="size-4" />
                </MenuTrigger>
                {/* The folder's name field and the add-project palette keep focus; Escape returns it here. */}
                <MenuPopup align="end" finalFocus={() => !addItemChosenRef.current}>
                  <MenuItem
                    onClick={() => {
                      addItemChosenRef.current = true;
                      props.onOpenAddProject();
                    }}
                  >
                    <PlusIcon />
                    {gt`Add project`}
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      addItemChosenRef.current = true;
                      createFolder();
                    }}
                  >
                    <FolderPlusIcon />
                    {gt`New folder`}
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </li>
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
      {renamingFolder ? (
        <FolderNameInput
          key={renamingFolder.id}
          name={renamingFolder.name}
          onCommit={(name) => {
            const store = useUiStateStore.getState();
            store.renameProjectListFolder(renamingFolder.id, name);
            store.setRenamingProjectListFolderId(null);
          }}
          onCancel={() => useUiStateStore.getState().setRenamingProjectListFolderId(null)}
        />
      ) : null}
    </nav>
  );
}

/** A tile's look: the square, its label under it, and the attention badge on its corner. */
function TileButton({
  label,
  count = 0,
  dropTarget = false,
  className,
  children,
  ...rest
}: {
  label: string;
  count?: number;
  dropTarget?: boolean;
} & ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        "group/tile relative flex w-13 cursor-pointer flex-col items-center gap-1 rounded-lg pt-1 pb-0.5 text-3xs text-sidebar-muted-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:text-sidebar-foreground",
        className,
      )}
    >
      <span
        className={cn(
          "flex size-9 items-center justify-center rounded-lg bg-sidebar-foreground/7 text-sidebar-foreground ring-1 ring-transparent ring-inset transition-colors group-hover/tile:bg-sidebar-foreground/12 group-aria-pressed/tile:bg-sidebar-foreground/14 group-aria-pressed/tile:ring-sidebar-foreground/20 group-data-popup-open/tile:bg-sidebar-foreground/12",
          dropTarget && "bg-sidebar-foreground/14 ring-ring",
        )}
      >
        {children}
      </span>
      <span className="max-w-full truncate px-0.5 leading-tight" dir={textDirection(label)}>
        {label}
      </span>
      <SidebarCountBadge count={count} className="absolute -top-0.5 end-1 ring-2 ring-sidebar" />
    </button>
  );
}

function ScopeTile({
  accessibleLabel,
  tooltip,
  pressed,
  ...rest
}: {
  accessibleLabel: string;
  tooltip?: ReactNode;
  pressed: boolean;
} & ComponentProps<typeof TileButton>) {
  const gt = useGT();
  const count = rest.count ?? 0;
  // The badge is drawn for sight; the name carries the count for screen readers.
  const name =
    count > 0 ? gt`${{ name: accessibleLabel }}, ${{ count }} need you` : accessibleLabel;
  return (
    <SharedTooltipTrigger
      render={<TileButton aria-label={name} aria-pressed={pressed} {...rest} />}
      label={tooltip ?? accessibleLabel}
      side="bottom"
    />
  );
}

function FolderTile(props: {
  folder: ProjectListFolder;
  projects: readonly SidebarProjectSnapshot[];
  count: number;
  first: boolean;
  last: boolean;
  selectedKeys: readonly string[];
  onSelect: (keys: readonly string[]) => void;
}) {
  const gt = useGT();
  const { folder, projects } = props;
  const { setNodeRef, isOver } = useDroppable({ id: folderDropId(folder.id) });
  const projectKeys = projects.map((project) => project.projectKey);
  const identity = deriveProjectIdentity(folder.name);
  const store = useUiStateStore.getState;
  const showMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    // Left and right follow the row as it reads, so they swap in right-to-left text.
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const earlier = rtl ? gt`Move right` : gt`Move left`;
    const later = rtl ? gt`Move left` : gt`Move right`;
    const items: ContextMenuItem[] = [
      { id: "rename", label: gt`Rename folder` },
      ...(props.first ? [] : [{ id: "move-earlier", label: earlier }]),
      ...(props.last ? [] : [{ id: "move-later", label: later }]),
      ...(projects.length > 0
        ? [
            {
              id: "remove-from-folder",
              label: gt`Remove from folder`,
              children: projects.map((project) => ({
                id: `${REMOVE_FROM_FOLDER_ITEM_PREFIX}${project.projectKey}`,
                label: project.displayName,
              })),
            },
          ]
        : []),
      { id: "delete", label: gt`Delete folder`, destructive: true, separatorBefore: true },
    ];
    const position = { x: event.clientX, y: event.clientY };
    const source = contextMenuSourceOf(event);
    void (async () => {
      const clicked = await settlePromise(() => api.contextMenu.show(items, position, source));
      if (clicked._tag === "Failure") return;
      if (clicked.value?.startsWith(REMOVE_FROM_FOLDER_ITEM_PREFIX)) {
        const projectKey = clicked.value.slice(REMOVE_FROM_FOLDER_ITEM_PREFIX.length);
        const project = projects.find((candidate) => candidate.projectKey === projectKey);
        if (project) store().moveProjectsToFolder(projectGroupOrderKeys(project), null);
        return;
      }
      switch (clicked.value) {
        case "rename":
          store().setRenamingProjectListFolderId(folder.id);
          return;
        case "move-earlier":
          store().moveProjectListFolder(folder.id, -1);
          return;
        case "move-later":
          store().moveProjectListFolder(folder.id, 1);
          return;
        case "delete":
          store().deleteProjectListFolder(folder.id);
          return;
      }
    })();
  };
  return (
    <li ref={setNodeRef} data-drop-target={isOver || undefined} className="shrink-0">
      <ScopeTile
        label={folder.name}
        accessibleLabel={folder.name}
        tooltip={
          projects.length === 0
            ? gt`${{ folder: folder.name }}: drag projects here`
            : `${folder.name} · ${projects.map((project) => project.displayName).join(", ")}`
        }
        count={props.count}
        pressed={isFolderSelected(projects, props.selectedKeys)}
        dropTarget={isOver}
        onContextMenu={showMenu}
        onDoubleClick={() => store().setRenamingProjectListFolderId(folder.id)}
        onClick={(event) => {
          if (projectKeys.length === 0) return;
          if (!togglesScope(event)) {
            props.onSelect(projectKeys);
            return;
          }
          // A modifier adds the folder's projects to the scope, or takes them all out.
          const selected = new Set(props.selectedKeys);
          props.onSelect(
            projectKeys.every((key) => selected.has(key))
              ? props.selectedKeys.filter((key) => !projectKeys.includes(key))
              : [...props.selectedKeys, ...projectKeys.filter((key) => !selected.has(key))],
          );
        }}
      >
        <span
          aria-hidden
          className={cn("text-sm font-semibold", projectIconColorClassName(identity.color))}
        >
          {Array.from(folder.name.trim())[0]?.toLocaleUpperCase() ?? "?"}
        </span>
      </ScopeTile>
    </li>
  );
}

function ProjectTile(props: {
  project: SidebarProjectSnapshot;
  count: number;
  pressed: boolean;
  onSelect: (keys: readonly string[]) => void;
  onToggle: (key: string) => void;
  onContextMenu: SidebarProjectListProps["onContextMenu"];
}) {
  const { project } = props;
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: project.projectKey,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("shrink-0", isDragging && "opacity-40")}
    >
      <ScopeTile
        {...listeners}
        label={project.displayName}
        accessibleLabel={project.displayName}
        count={props.count}
        pressed={props.pressed}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            project,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        onClick={(event) => {
          if (togglesScope(event)) props.onToggle(project.projectKey);
          else props.onSelect([project.projectKey]);
        }}
      >
        {/* The row scrolls, so with many projects only tiles on screen load icons. */}
        <ProjectFavicon project={project} className="size-5" defer />
      </ScopeTile>
    </li>
  );
}

/** The tile that follows the pointer while a project drags; its own tile marks where it lands. */
function ProjectDragPreview(props: { project: SidebarProjectSnapshot }) {
  return (
    <div className="flex size-9 cursor-grabbing items-center justify-center rounded-lg bg-sidebar shadow-md ring-1 ring-sidebar-border">
      <ProjectFavicon project={props.project} className="size-5" />
    </div>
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
      className="mt-1.5 w-full min-w-0 rounded-sm bg-card px-1.5 py-1 text-sm text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground"
    />
  );
}
