import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  ChartColumnIcon,
  SettingsIcon,
  type LucideIcon,
} from "lucide-react";
import { useGT } from "gt-react";
import { memo, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";

import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { usePrimaryPlaybookOffered } from "../../state/playbook";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { MacModeSlot } from "../chat/ChatModeSwitch";
import { cn, isMacPlatform } from "../../lib/utils";
import { PutmanCodeMark } from "../PutmanCodeMark";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "../ui/sidebar";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarAccountButton } from "./SidebarAccountCard";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import {
  SidebarUpdateArchitectureWarning,
  SidebarUpdateManualInstallNotice,
  SidebarUpdatePill,
} from "./SidebarUpdatePill";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdropVariant ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 flex h-8 min-w-0 flex-1 flex-wrap content-start items-center gap-x-2 overflow-hidden py-0.5">
        <div
          className={cn(
            "flex shrink-0 items-center gap-1",
            isElectron && isMacPlatform(navigator.platform) && "flex-1",
          )}
        >
          <SidebarBrand onBackdrop={backdropVariant !== null} />
          {isElectron ? (
            <div className="flex items-center">
              <div className="hidden items-center md:flex">
                <HistoryNavigationButton direction="back" onBackdrop={backdropVariant !== null} />
                <HistoryNavigationButton
                  direction="forward"
                  onBackdrop={backdropVariant !== null}
                />
              </div>
            </div>
          ) : null}
          <MacModeSlot />
        </div>
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex gap-1">
        <SidebarBrandMark onBackdrop={false} />
        {isElectron && isMacPlatform(navigator.platform) ? <div className="w-[5.75rem]" /> : null}
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className={cn(
            "[-webkit-app-region:no-drag]",
            onBackdrop && "relative top-auto translate-y-0",
          )}
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-sm"
          variant={onBackdrop ? "media-navigation" : "ghost"}
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarBrand({ onBackdrop }: { onBackdrop: boolean }) {
  const gt = useGT();
  return (
    <Link
      aria-label={gt`Stoke home`}
      className={cn(
        "relative z-10 ml-[var(--workspace-titlebar-content-left)] hidden h-7 w-fit min-w-0 shrink-0 items-center overflow-hidden rounded-md outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset md:flex",
        onBackdrop ? "text-white" : "text-foreground",
      )}
      to="/"
    >
      <SidebarBrandMark onBackdrop={onBackdrop} />
    </Link>
  );
}

function SidebarBrandMark({ onBackdrop }: { onBackdrop: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-2 text-sm font-semibold tracking-tight",
        onBackdrop && "text-white",
      )}
    >
      <PutmanCodeMark aria-hidden className="size-5 shrink-0" />
      {/* PutmanCode: the Ember wordmark is set in the display serif. */}
      <span className="font-display text-lg leading-none font-normal tracking-display">Stoke</span>
    </span>
  );
}

/** A footer page button: an icon with a tooltip, marked current while its page is open. */
function SidebarFooterIconButton({
  icon: Icon,
  label,
  active,
  onClick,
  children,
}: {
  icon: LucideIcon;
  label: string;
  active: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        side="top"
        label={label}
        render={
          <SidebarMenuButton
            size="icon"
            className="relative"
            aria-label={label}
            aria-current={active ? "page" : undefined}
            isActive={active}
            onClick={onClick}
          />
        }
      >
        <Icon strokeWidth={1.7} />
        {children}
      </SharedTooltipTrigger>
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu({
  projectsMenu,
}: {
  projectsMenu: ReactNode;
}) {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const path = useLocation({ select: (location) => location.pathname });
  const isOnUtilityPage = isSidebarUtilityPage(path);
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  // Shown only where the primary environment offers this device a playbook, or while it is open.
  const playbookOffered = usePrimaryPlaybookOffered() || path === "/playbook";
  const follow = (action: () => void) => {
    if (isMobile) setOpenMobile(false);
    action();
  };

  return (
    // PutmanCode: the account on the left, the pages on the right; undo and updates take the room
    // between them. Two lists, so the pages hold the right edge whatever shows in between.
    // Keep room for undo and updates at the minimum sidebar width.
    <div className="flex min-w-0 items-center gap-1 @max-[14.5rem]:has-[[data-host-pressure]]:[&_[data-size=icon]]:max-w-6">
      <SidebarMenu className="min-w-0 flex-1 flex-row items-center">
        <SidebarMenuItem className="shrink-0">
          <SidebarAccountButton />
        </SidebarMenuItem>
        <SidebarThreadUndoNotice />
        <SidebarUpdatePill />
        <SidebarHostPressureWarning />
      </SidebarMenu>
      <SidebarMenu className="w-auto shrink-0 flex-row items-center">
        {/* Leads the pages, so it sits beside the update button whatever else shows. */}
        {projectsMenu ? (
          <SidebarMenuItem className="shrink-0">{projectsMenu}</SidebarMenuItem>
        ) : null}
        {isOnUtilityPage ? (
          <SidebarFooterIconButton
            icon={ArrowLeftIcon}
            label={gt`Back`}
            active={false}
            onClick={() => follow(() => void navigateToMainApp())}
          />
        ) : null}
        <SidebarFooterIconButton
          icon={ChartColumnIcon}
          label={gt`Usage`}
          active={path === "/usage"}
          onClick={() => follow(() => void navigate({ to: "/usage" }))}
        />
        {playbookOffered ? (
          <SidebarFooterIconButton
            icon={BookOpenIcon}
            label={gt`Engineering Playbook`}
            active={path === "/playbook"}
            onClick={() => follow(() => void navigate({ to: "/playbook" }))}
          />
        ) : null}
        <SidebarFooterIconButton
          icon={SettingsIcon}
          label={gt`Settings`}
          active={false}
          onClick={() => follow(() => void navigate({ to: "/settings" }))}
        >
          {hasMcpFailures ? (
            <span
              aria-hidden
              className="absolute end-1.5 top-1.5 size-2 rounded-full bg-warning ring-2 ring-sidebar"
            />
          ) : null}
        </SidebarFooterIconButton>
      </SidebarMenu>
    </div>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  isElectron,
  projectsMenu,
}: {
  isElectron: boolean;
  /** PutmanCode: the More projects button for projects off the tile row, when it applies. */
  projectsMenu: ReactNode;
}) {
  return (
    <SidebarFooter className="@container">
      <div className="flex flex-col gap-2 empty:hidden">
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
        <SidebarUpdateManualInstallNotice />
      </div>
      {/* PutmanCode: one compact row. Usage meters live on the Usage page and in the chat header. */}
      <div className={cn(isElectron && "drag-region")}>
        <SidebarUtilityMenu projectsMenu={projectsMenu} />
      </div>
    </SidebarFooter>
  );
});
