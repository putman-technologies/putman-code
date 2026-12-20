import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ActivityIcon, ChevronsUpDownIcon, Settings2Icon } from "lucide-react";

import { cn } from "~/lib/utils";
import {
  useEnvironmentMachines,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { connectionPhaseDotClassName } from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { serverStatusSettingsLink } from "../ServerStatusPage.logic";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { useSidebarMobile } from "../ui/sidebar";

type GT = ReturnType<typeof useGT>;

function connectionStatusText(phase: EnvironmentConnectionPhase, enabled: boolean, gt: GT) {
  if (!enabled && phase !== "unsupported") {
    return gt({ context: "environment switched off" })`Off`;
  }
  switch (phase) {
    case "connected":
      return gt`Connected`;
    case "connecting":
      return gt`Connecting…`;
    case "reconnecting":
      return gt`Reconnecting…`;
    case "unsupported":
      return gt`Client not supported`;
    case "error":
      return gt`Connection failed`;
    case "offline":
      return gt`Offline`;
    case "available":
      return gt`Not connected`;
  }
}

/**
 * PutmanCode: the machine this app runs on, at the top of the sidebar, with every other
 * machine one click away.
 */
export function SidebarWorkspaceCard() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const machineById = useEnvironmentMachines();
  const current =
    environments.find((environment) => environment.environmentId === primaryEnvironmentId) ??
    environments[0];
  if (!current) return null;

  const closeOnMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  const currentPhase = current.connection.phase;
  const currentMachine = machineById.get(current.environmentId) ?? "server";

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            className="group/workspace mb-1 flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-1.5 py-1.5 text-start outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-sidebar-row-hover group-data-[collapsible=icon]:hidden"
          />
        }
        aria-label={gt`Environments`}
      >
        <span
          aria-hidden
          className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-linear-to-br from-primary to-primary/60 text-primary-foreground shadow-xs ring-1 ring-inset ring-black/10"
        >
          <EnvironmentMachineIcon kind={currentMachine} className="size-4" strokeWidth={1.8} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-sidebar-foreground">
            {current.label}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-sidebar-muted-foreground">
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                connectionPhaseDotClassName(current.entry.enabled ? currentPhase : "offline"),
              )}
            />
            <span className="truncate">
              {connectionStatusText(currentPhase, current.entry.enabled, gt)}
            </span>
          </span>
        </span>
        <ChevronsUpDownIcon
          aria-hidden
          className="size-4 shrink-0 text-sidebar-muted-foreground group-hover/workspace:text-sidebar-foreground"
        />
      </MenuTrigger>
      <MenuPopup align="start" side="bottom" className="min-w-64">
        <MenuGroup>
          <MenuGroupLabel>{gt`Environments`}</MenuGroupLabel>
          {environments.map((environment) => {
            const link = serverStatusSettingsLink(environment, Boolean(window.desktopBridge));
            const phase = environment.connection.phase;
            return (
              <MenuItem
                key={environment.environmentId}
                onClick={() => {
                  closeOnMobile();
                  void (link.to === "/settings/access"
                    ? navigate({ to: "/settings/access", search: { machine: link.machine } })
                    : navigate({ to: "/settings/connections", hash: link.hash }));
                }}
              >
                <EnvironmentMachineIcon
                  kind={machineById.get(environment.environmentId) ?? "server"}
                />
                <MenuItemLabel>{environment.label}</MenuItemLabel>
                <MenuItemDetail>
                  <span className="flex items-center gap-1.5 text-xs">
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 rounded-full",
                        connectionPhaseDotClassName(environment.entry.enabled ? phase : "offline"),
                      )}
                    />
                    {connectionStatusText(phase, environment.entry.enabled, gt)}
                  </span>
                </MenuItemDetail>
              </MenuItem>
            );
          })}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem
          onClick={() => {
            closeOnMobile();
            void navigate({ to: "/server-status" });
          }}
        >
          <ActivityIcon />
          <MenuItemLabel>{gt`Server Status`}</MenuItemLabel>
        </MenuItem>
        <MenuItem
          onClick={() => {
            closeOnMobile();
            void navigate({ to: "/settings/connections" });
          }}
        >
          <Settings2Icon />
          <MenuItemLabel>{gt`Open in Settings`}</MenuItemLabel>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
