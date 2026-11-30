import { useLocation, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ServerIcon,
  BrainIcon,
  WorkflowIcon,
  LayersIcon,
  MessageCircleIcon,
  PanelsTopLeftIcon,
  PencilIcon,
} from "lucide-react";
import { useState } from "react";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";
import { linearBoardUrl } from "@t3tools/shared/linearBoard";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { readLocalApi } from "../../localApi";
import { isElectron } from "../../env";
import { useNavigateToMainApp } from "./mainAppLocation";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useSidebar } from "../ui/sidebar";

export function WorkspaceRail() {
  const gt = useGT(),
    navigate = useNavigate(),
    home = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebar();
  const path = useLocation({ select: (loc) => loc.pathname });
  const inProjectThread = useRouterState({
    select: (state) =>
      state.matches.some((match) => match.routeId === "/_chat/$environmentId/$threadId"),
  });
  const [board, save] = useLocalStorage("putmancode:linear-board", "", Schema.String);
  const [editing, edit] = useState(false),
    [draft, setDraft] = useState(""),
    [error, setError] = useState("");
  function configure() {
    setDraft(board);
    setError("");
    edit(true);
  }
  async function openBoard(url: string) {
    try {
      const api = readLocalApi();
      if (api) await api.shell.openExternal(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      setError(gt("Could not open Linear."));
      edit(true);
    }
  }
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
      label: gt("Linear board"),
      icon: PanelsTopLeftIcon,
      active: false,
      click: () => {
        const url = linearBoardUrl(board);
        if (url) void openBoard(url);
        else configure();
      },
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
      {board && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt("Change Linear board")}
                className="mt-auto mb-2 rounded p-2 text-sidebar-muted-foreground hover:bg-sidebar-row-hover"
                onClick={configure}
              />
            }
          >
            <PencilIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="right">{gt("Change Linear board")}</TooltipPopup>
        </Tooltip>
      )}
      <Dialog open={editing} onOpenChange={edit}>
        <DialogContent>
          <DialogTitle>{gt("Pin your Linear board")}</DialogTitle>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const url = linearBoardUrl(draft);
              if (!url) {
                setError(gt("Paste an HTTPS board link from linear.app."));
                return;
              }
              save(url);
              edit(false);
              void openBoard(url);
            }}
          >
            <label className="grid gap-1 text-sm">
              {gt("Linear board URL")}
              <Input
                value={draft}
                placeholder="https://linear.app/…"
                onChange={(e) => setDraft(e.target.value)}
                autoFocus
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <Button type="submit">{gt("Save and open")}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </nav>
  );
}
