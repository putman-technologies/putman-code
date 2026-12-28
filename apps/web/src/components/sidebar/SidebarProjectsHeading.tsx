import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

/**
 * PutmanCode's project tree heading. The tree lists only projects with active chats, hence its
 * name. The project menu and add-project button sit on it, and the project rows hang off its line.
 */
export function SidebarProjectsHeading({
  projectScope,
  onAddProject,
  mineOnly,
  onMineOnlyChange,
}: {
  projectScope: ReactNode;
  onAddProject: () => void;
  /** Whether only the viewer's own chats show; null where nobody else works here. */
  mineOnly: boolean | null;
  onMineOnlyChange: (mineOnly: boolean) => void;
}) {
  const gt = useGT();
  return (
    <div className="mt-3 flex h-7 items-center gap-1 ps-2">
      <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-sidebar-muted-foreground">
        {gt`Active Projects`}
      </h2>
      <div className="flex shrink-0 items-center gap-0.5 [&_[data-slot=sidebar-menu-button]]:size-6">
        {mineOnly === null ? null : (
          <ToggleGroup
            aria-label={gt`Whose chats`}
            value={[mineOnly ? "mine" : "all"]}
            onValueChange={(values) => {
              const next = values[0];
              if (next === "mine" || next === "all") onMineOnlyChange(next === "mine");
            }}
          >
            <ToggleGroupItem value="all">{gt({
              context: "sidebar: everyone's chats",
            })`All`}</ToggleGroupItem>
            <ToggleGroupItem value="mine">{gt({
              context: "sidebar: only my chats",
            })`Mine`}</ToggleGroupItem>
          </ToggleGroup>
        )}
        {projectScope}
        <SidebarHeaderIconButton label={gt`Add project`} onClick={onAddProject}>
          <PlusIcon aria-hidden className="size-3.5" />
        </SidebarHeaderIconButton>
      </div>
    </div>
  );
}
