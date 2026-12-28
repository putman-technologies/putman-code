import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BookOpenIcon,
  ChartColumnIcon,
  MessageCircleIcon,
  SquarePenIcon,
  type LucideIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import type { ComponentProps, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { isElectron } from "../../env";
import { AuthPersonalAssistantScope } from "@t3tools/contracts";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { usePrimaryPlaybookOffered } from "../../state/playbook";
import { useEnvironmentScopeDenied } from "../../state/session";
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
 * PutmanCode's labeled sidebar navigation: new thread, Usage, the projects without active chats,
 * and Lyd in the desktop app. Server Status lives in the workspace card's menu at the top.
 */
export function SidebarNavRows({
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadTooltip,
  projectsRow,
}: {
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadTooltip: ReactNode | null;
  /** Sits above Lyd, as the user asked. */
  projectsRow?: ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const path = useLocation({ select: (loc) => loc.pathname });
  // Shown only where the primary environment offers this device a playbook, or while it is open.
  const playbookOffered = usePrimaryPlaybookOffered() || path === "/playbook";
  // A person signed in to someone else's environment cannot use its owner's Lyd.
  const assistantDenied = useEnvironmentScopeDenied(
    usePrimaryEnvironmentId(),
    AuthPersonalAssistantScope,
  );
  function follow(action: () => void) {
    if (isMobile) setOpenMobile(false);
    action();
  }
  const pageRow = (page: {
    label: string;
    icon: LucideIcon;
    active: boolean;
    to: "/usage" | "/lyd" | "/playbook";
  }) => (
    <SidebarMenuItem key={page.to}>
      <NavRow
        icon={page.icon}
        label={page.label}
        active={page.active}
        onClick={() => follow(() => void navigate({ to: page.to }))}
      />
    </SidebarMenuItem>
  );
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
        {pageRow({
          label: gt`Usage`,
          icon: ChartColumnIcon,
          active: path === "/usage",
          to: "/usage",
        })}
        {playbookOffered
          ? pageRow({
              label: gt`Engineering Playbook`,
              icon: BookOpenIcon,
              active: path === "/playbook",
              to: "/playbook",
            })
          : null}
        {projectsRow ? <SidebarMenuItem>{projectsRow}</SidebarMenuItem> : null}
        {isElectron && !assistantDenied
          ? pageRow({
              label: gt`Lyd`,
              icon: MessageCircleIcon,
              active: path === "/lyd",
              to: "/lyd",
            })
          : null}
      </SidebarMenu>
    </nav>
  );
}
