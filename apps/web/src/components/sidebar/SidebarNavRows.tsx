import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BrainIcon,
  ChartColumnIcon,
  MessageCircleIcon,
  PanelsTopLeftIcon,
  ServerIcon,
  SquarePenIcon,
  type LucideIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import type { ComponentProps, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { isElectron } from "../../env";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";

function NavRow({
  icon: Icon,
  label,
  active = false,
  hint,
  ...rest
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  hint?: string | null | undefined;
} & Omit<ComponentProps<typeof SidebarMenuButton>, "children" | "isActive">) {
  return (
    <SidebarMenuButton {...rest} aria-current={active ? "page" : undefined} isActive={active}>
      <Icon strokeWidth={1.7} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint ? (
        // The shortcut is a visual hint; the row's name stays its label, as the old button's was.
        <span
          aria-hidden
          className="shrink-0 text-xs font-normal tabular-nums text-sidebar-muted-foreground/70"
        >
          {hint}
        </span>
      ) : null}
    </SidebarMenuButton>
  );
}

/**
 * PutmanCode's labeled sidebar navigation: new thread, then the workspace pages that used to sit
 * in an icon rail beside the sidebar, and Usage from the old header icons.
 */
export function SidebarNavRows({
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadTooltip,
}: {
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadTooltip: ReactNode | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const path = useLocation({ select: (loc) => loc.pathname });
  const linearIssues = useLocation({
    select: (loc) => loc.pathname === "/issues" && loc.search.host === "linear.app",
  });
  function follow(action: () => void) {
    if (isMobile) setOpenMobile(false);
    action();
  }
  const pages = [
    {
      label: gt`Tasks`,
      icon: PanelsTopLeftIcon,
      active: path === "/tasks" || (!isElectron && linearIssues),
      to: "/tasks",
    },
    {
      label: gt`Second Brain`,
      icon: BrainIcon,
      active: path === "/second-brain",
      to: "/second-brain",
    },
    {
      label: gt`Usage`,
      icon: ChartColumnIcon,
      active: path === "/usage",
      to: "/usage",
    },
    {
      label: gt`Server Status`,
      icon: ServerIcon,
      active: path === "/server-status",
      to: "/server-status",
    },
    ...(isElectron
      ? [{ label: gt`Lyd`, icon: MessageCircleIcon, active: path === "/lyd", to: "/lyd" }]
      : []),
  ] as const;
  const newThreadRow = (
    <NavRow
      icon={SquarePenIcon}
      label={gt`New thread`}
      hint={newThreadShortcutLabel}
      disabled={newThreadDisabled}
      onClick={onNewThread}
    />
  );
  return (
    <nav aria-label={gt`Workspace navigation`}>
      <SidebarMenu>
        <SidebarMenuItem>
          {newThreadTooltip ? (
            <SharedTooltipTrigger render={newThreadRow} label={newThreadTooltip} side="right" />
          ) : (
            newThreadRow
          )}
        </SidebarMenuItem>
        {pages.map(({ label, icon, active, to }) => (
          <SidebarMenuItem key={to}>
            <NavRow
              icon={icon}
              label={label}
              active={active}
              onClick={() => follow(() => void navigate({ to }))}
            />
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </nav>
  );
}
