import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { useGT } from "gt-react";
import { FolderIcon, PlusIcon } from "lucide-react";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { textDirection } from "../../textDirection";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SidebarMenuButton } from "../ui/sidebar";

/**
 * PutmanCode: the sidebar's project tree lists only projects with active chats. This row holds
 * the rest; picking one starts a thread in it, and that thread brings its folder back.
 */
export function SidebarProjectsMenu({
  projects,
  onStartThread,
  onAddProject,
}: {
  projects: readonly SidebarProjectSnapshot[];
  onStartThread: (project: SidebarProjectSnapshot) => void;
  onAddProject: () => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger render={<SidebarMenuButton />}>
        <FolderIcon strokeWidth={1.7} />
        <span className="min-w-0 flex-1 truncate">{gt`Projects`}</span>
        {projects.length > 0 ? (
          // The count is a visual hint; the row's name stays its label.
          <span
            aria-hidden
            className="shrink-0 text-xs font-normal tabular-nums text-sidebar-muted-foreground/70"
          >
            {projects.length}
          </span>
        ) : null}
      </MenuTrigger>
      <MenuPopup side="right" align="start" className="min-w-56">
        <MenuGroup>
          <MenuGroupLabel>{gt`No active chats`}</MenuGroupLabel>
          {projects.length === 0 ? (
            <MenuItem disabled>
              <MenuItemLabel>{gt`Every project has active chats.`}</MenuItemLabel>
            </MenuItem>
          ) : (
            projects.map((project) => (
              <MenuItem key={project.projectKey} onClick={() => onStartThread(project)}>
                <ProjectFavicon
                  project={project}
                  fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                  className="size-4 shrink-0"
                />
                <MenuItemLabel>
                  <span dir={textDirection(project.displayName)}>{project.displayName}</span>
                </MenuItemLabel>
              </MenuItem>
            ))
          )}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={onAddProject}>
          <PlusIcon />
          <MenuItemLabel>{gt`Add project`}</MenuItemLabel>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
