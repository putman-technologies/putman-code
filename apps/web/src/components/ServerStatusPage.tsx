import { Button } from "./ui/button";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { EnvironmentId } from "@t3tools/contracts";
import { serverEnvironment } from "../state/server";
import { formatBytes } from "../lib/formatBytes";
import { useAtomValue } from "@effect/atom-react";
import {
  connectionStatusTitle,
  connectionErrorText,
  upstreamRuntimeWarning,
} from "@t3tools/client-runtime/connection";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ServerIcon, TriangleAlertIcon } from "lucide-react";
import { isElectron } from "../env";
import { environmentCatalog } from "../connection/catalog";
import { useLiveRefresh } from "../hooks/useLiveRefresh";
import { type EnvironmentPresentation, useEnvironments } from "../state/environments";
import { useAtomCommand } from "../state/use-atom-command";
import { slowRpcAckRequestsAtom } from "../rpc/requestLatencyState";
import { ConnectionStatusDot, connectionPhaseDotClassName } from "./ConnectionStatusDot";
import { HOST_RESOURCES_REFRESH_MS, serverStatusSettingsLink } from "./ServerStatusPage.logic";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { SidebarInset } from "./ui/sidebar";

export function ServerStatusPage() {
  const gt = useGT(),
    m = useMessages();
  const { isReady, environments } = useEnvironments();
  const slow = useAtomValue(slowRpcAckRequestsAtom);
  return (
    <SidebarInset className="h-dvh min-w-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <ServerIcon className="size-4" />
        <h1 className="text-sm font-semibold">{gt("Server Status")}</h1>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
        <div className="mx-auto max-w-3xl space-y-8 px-5 py-8 sm:px-8">
          <section>
            <h2 className="text-xl font-medium">{gt("Server connections")}</h2>
            {environments.length ? (
              <ul className="mt-4 divide-y rounded-xl border bg-card px-4">
                {environments.map((e) => {
                  const descriptor = e.serverConfig?.environment,
                    error = connectionErrorText(e.connection, m),
                    runtimeWarning = upstreamRuntimeWarning(e, m);
                  return (
                    <li key={e.environmentId} className="py-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="break-all font-medium">{e.label}</h3>
                        <span className="inline-flex items-center gap-2 text-sm">
                          <ConnectionStatusDot
                            dotClassName={connectionPhaseDotClassName(e.connection.phase)}
                          />
                          {connectionStatusTitle(e.connection, m)}
                        </span>
                      </div>
                      {descriptor && (
                        <p className="mt-1 text-sm text-muted-foreground">
                          {[
                            descriptor.platform.os,
                            descriptor.platform.arch,
                            descriptor.serverVersion,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                      {runtimeWarning && (
                        <Alert variant="warning" className="mt-3">
                          <TriangleAlertIcon />
                          <AlertTitle>{runtimeWarning.title}</AlertTitle>
                          <AlertDescription>{runtimeWarning.reason}</AlertDescription>
                        </Alert>
                      )}
                      {e.connection.phase === "connected" && (
                        <HostResources environmentId={e.environmentId} />
                      )}
                      {error && <p className="mt-2 break-words text-sm">{error}</p>}
                      <EnvironmentActions environment={e} />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-3 text-muted-foreground">
                {isReady ? gt("No servers configured.") : gt("Loading server connections…")}
              </p>
            )}
          </section>
          <section>
            <h2 className="text-base font-medium">{gt("Slow requests")}</h2>
            {slow.length ? (
              <ul className="mt-2 divide-y rounded-lg border px-4">
                {slow.map((r) => (
                  <li key={r.requestId} className="py-3 text-sm">
                    <strong>{r.tag}</strong>
                    <p className="text-muted-foreground">
                      {gt("Started {time}", { time: new Date(r.startedAt).toLocaleTimeString() })}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">
                {gt("No slow requests on this device.")}
              </p>
            )}
          </section>
        </div>
      </div>
    </SidebarInset>
  );
}

function EnvironmentActions({ environment }: { environment: EnvironmentPresentation }) {
  const gt = useGT();
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const setEnabled = useAtomCommand(environmentCatalog.setEnabled);
  const { environmentId } = environment;
  const link = serverStatusSettingsLink(environment, Boolean(window.desktopBridge));
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          // A retry does nothing while the environment is switched off.
          void (environment.entry.enabled
            ? retryNow(environmentId)
            : setEnabled({ environmentId, enabled: true }))
        }
      >
        {gt("Reconnect")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        render={
          link.to === "/settings/access" ? (
            <Link to="/settings/access" search={{ machine: link.machine }} />
          ) : (
            <Link to="/settings/connections" hash={link.hash} />
          )
        }
      >
        {gt("Open in Settings")}
      </Button>
    </div>
  );
}

function HostResources({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT(),
    atom = serverEnvironment.hostResources({ environmentId, input: {} }),
    result = useAtomValue(atom);
  const refresh = () => appAtomRegistry.refresh(atom);
  useLiveRefresh(refresh, {
    key: `server-status:host-resources:${environmentId}`,
    intervalMs: HOST_RESOURCES_REFRESH_MS,
  });
  const snapshot = result._tag === "Success" ? result.value : null;
  const details = snapshot
    ? [
        snapshot.cpuUtilization === null
          ? gt("CPU usage unavailable")
          : gt("CPU {percent}%", { percent: Math.round(snapshot.cpuUtilization * 100) }),
        snapshot.totalMemoryBytes > 0
          ? gt("{available} of {total} memory available", {
              available: formatBytes(snapshot.availableMemoryBytes),
              total: formatBytes(snapshot.totalMemoryBytes),
            })
          : gt("Memory unavailable"),
        gt("Sampled {time}", { time: new Date(snapshot.sampledAt).toLocaleTimeString() }),
        ...(result.waiting ? [gt("Refreshing…")] : []),
      ].join(" · ")
    : result._tag === "Failure"
      ? gt("Host metrics unavailable.")
      : gt("Checking host metrics…");
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-1">
      <p className="text-xs text-muted-foreground">{details}</p>
      <Button variant="ghost" size="sm" onClick={refresh}>
        {gt("Refresh metrics")}
      </Button>
    </div>
  );
}
