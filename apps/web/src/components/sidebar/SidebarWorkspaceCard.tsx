import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ActivityIcon, ChevronDownIcon, Settings2Icon } from "lucide-react";

import { cn } from "~/lib/utils";
import { isClientHostEnvironment } from "~/state/clientHostEnvironment";
import {
  useEnvironmentMachines,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";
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
import { shortEnvironmentLabel } from "./approvalsInbox.logic";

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

const MAX_SERVER_CHIPS = 3;

/**
 * PutmanCode: a slim row at the top of the sidebar naming the servers this app shows chats from:
 * "All servers" with a chip per server when there are several, else the one machine and its
 * status. This computer's own server is left out of the row while there are others. Its menu
 * lists every machine.
 */
export function SidebarWorkspaceCard() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const machineById = useEnvironmentMachines();
  const isDesktopRenderer = window.desktopBridge !== undefined;
  const otherEnvironments = environments.filter(
    (environment) =>
      !isClientHostEnvironment(
        environment.environmentId,
        hostEnvironmentId,
        environment.entry.target,
        isDesktopRenderer,
      ),
  );
  const rowEnvironments = otherEnvironments.length > 0 ? otherEnvironments : environments;
  const current =
    rowEnvironments.find((environment) => environment.environmentId === primaryEnvironmentId) ??
    rowEnvironments[0];
  if (!current) return null;

  const closeOnMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  const currentPhase = current.connection.phase;
  const currentMachine = machineById.get(current.environmentId) ?? "server";
  const many = rowEnvironments.length > 1;
  const isConnected = (environment: (typeof environments)[number]) =>
    environment.entry.enabled && environment.connection.phase === "connected";
  const connectedCount = rowEnvironments.filter(isConnected).length;
  // The primary machine first, so its chip leads the stack.
  const chipEnvironments = [
    current,
    ...rowEnvironments.filter((environment) => environment !== current),
  ].slice(0, MAX_SERVER_CHIPS);

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            className="group/workspace mb-1 flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-(--control-radius) px-1.5 text-start outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-sidebar-row-hover group-data-[collapsible=icon]:hidden"
          />
        }
        aria-label={gt`Environments`}
      >
        {many ? (
          <span aria-hidden className="flex shrink-0 -space-x-1">
            {chipEnvironments.map((environment, index) => (
              <span
                key={environment.environmentId}
                className={cn(
                  "inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-3xs leading-none font-semibold ring-2 ring-sidebar",
                  index === 0
                    ? "bg-primary text-primary-foreground"
                    : "bg-sidebar-foreground/14 text-sidebar-foreground",
                  !isConnected(environment) && "opacity-50",
                )}
              >
                {shortEnvironmentLabel(environment.label)}
              </span>
            ))}
          </span>
        ) : (
          <span
            aria-hidden
            className="flex size-5 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground"
          >
            <EnvironmentMachineIcon kind={currentMachine} className="size-3" strokeWidth={2} />
          </span>
        )}
        <span className="min-w-0 truncate text-sm font-medium text-sidebar-foreground">
          {many ? gt`All servers` : current.label}
        </span>
        {many ? (
          connectedCount < rowEnvironments.length ? (
            <span className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
              {gt`${{ connected: connectedCount }} of ${{ total: rowEnvironments.length }} on`}
            </span>
          ) : null
        ) : (
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              connectionPhaseDotClassName(current.entry.enabled ? currentPhase : "offline"),
            )}
          />
        )}
        <ChevronDownIcon
          aria-hidden
          className="ms-auto size-3.5 shrink-0 text-sidebar-muted-foreground group-hover/workspace:text-sidebar-foreground"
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
