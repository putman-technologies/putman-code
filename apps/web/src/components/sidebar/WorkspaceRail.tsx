import { useLocation, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ServerIcon,
  BrainIcon,
  WorkflowIcon,
  LayersIcon,
  MessageCircleIcon,
  PanelsTopLeftIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import { isElectron } from "../../env";
import { useNavigateToMainApp } from "./mainAppLocation";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useSidebar } from "../ui/sidebar";

export function WorkspaceRail() {
  const gt = useGT(),
    navigate = useNavigate(),
    home = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebar();
  const path = useLocation({ select: (loc) => loc.pathname });
  const linearIssues = useLocation({
    select: (loc) => loc.pathname === "/issues" && loc.search.host === "linear.app",
  });
  const inProjectThread = useRouterState({
    select: (state) =>
      state.matches.some((match) => match.routeId === "/_chat/$environmentId/$threadId"),
  });
  function follow(action: () => void) {
    if (isMobile) setOpenMobile(false);
    action();
  }
  const links = [
    {
      label: gt("Projects"),
      icon: LayersIcon,
      active:
        inProjectThread ||
        path === "/" ||
        path.startsWith("/threads/") ||
        path.startsWith("/draft/"),
      click: () => follow(() => void home()),
    },
    {
      label: gt("Second Brain"),
      icon: BrainIcon,
      active: path === "/second-brain",
      click: () => follow(() => void navigate({ to: "/second-brain" })),
    },
    {
      label: gt("Orchestrator"),
      icon: WorkflowIcon,
      active: path === "/orchestrator" || path.startsWith("/orchestrator-chat/"),
      click: () => follow(() => void navigate({ to: "/orchestrator" })),
    },
    {
      label: gt("Server Status"),
      icon: ServerIcon,
      active: path === "/server-status",
      click: () => follow(() => void navigate({ to: "/server-status" })),
    },
    ...(isElectron
      ? [
          {
            label: gt("Open Lyd"),
            icon: MessageCircleIcon,
            active: path === "/lyd",
            click: () => follow(() => void navigate({ to: "/lyd" })),
          },
        ]
      : []),
    {
      label: gt("Tasks"),
      icon: PanelsTopLeftIcon,
      active: path === "/tasks" || (!isElectron && linearIssues),
      click: () => follow(() => void navigate({ to: "/tasks" })),
    },
  ];
  return (
    <nav
      aria-label={gt("Workspace navigation")}
      className="flex w-12 shrink-0 flex-col items-center gap-1.5 border-r border-sidebar-border px-1 pt-2 text-sidebar-foreground"
    >
      {links.map(({ label, icon: Icon, active, click }) => (
        <Tooltip key={label}>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={label}
                aria-current={active ? "page" : undefined}
                onClick={click}
                className="flex size-9 items-center justify-center rounded-lg text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-sidebar-row-hover aria-[current=page]:text-sidebar-foreground"
              />
            }
          >
            <Icon className="size-[18px]" strokeWidth={1.7} />
          </TooltipTrigger>
          <TooltipPopup side="right">{label}</TooltipPopup>
        </Tooltip>
      ))}
    </nav>
  );
}
