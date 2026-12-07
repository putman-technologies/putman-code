import { useAtomValue } from "@effect/atom-react";
import { Button } from "../../components/ui/Button";
import { appAtomRegistry } from "../../state/atom-registry";
import type { EnvironmentId } from "@t3tools/contracts";
import { serverEnvironment } from "../../state/server";
import { formatBytes } from "../../lib/formatBytes";
import { connectionStatusTitle, connectionErrorText } from "@t3tools/client-runtime/connection";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironments } from "../../state/environments";
import { SettingsScreen } from "../settings/components/SettingsScreen";

export function ServerStatusScreen() {
  const gt = useGT(),
    m = useMessages();
  const { isReady, environments } = useEnvironments();
  return (
    <SettingsScreen title={gt("Server Status")}>
      <ScreenScrollView contentContainerClassName="gap-4 p-4">
        <AppText className="text-xl font-t3-medium">{gt("Server connections")}</AppText>
        {!environments.length && (
          <AppText>
            {isReady ? gt("No servers configured.") : gt("Loading server connections…")}
          </AppText>
        )}
        {environments.map((e) => {
          const d = e.serverConfig?.environment,
            error = connectionErrorText(e.connection, m);
          return (
            <View key={e.environmentId} className="gap-1 rounded-xl border border-input-border p-3">
              <AppText className="font-t3-medium">{e.label}</AppText>
              <AppText>{connectionStatusTitle(e.connection, m)}</AppText>
              {d && (
                <AppText>
                  {[d.platform.os, d.platform.arch, d.serverVersion].filter(Boolean).join(" · ")}
                </AppText>
              )}
              {e.connection.phase === "connected" && (
                <HostResources environmentId={e.environmentId} />
              )}
              {error && <AppText>{error}</AppText>}
            </View>
          );
        })}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function HostResources({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT(),
    atom = serverEnvironment.hostResources({ environmentId, input: {} }),
    result = useAtomValue(atom);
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
      ].join(" · ")
    : result._tag === "Failure"
      ? gt("Host metrics unavailable.")
      : gt("Checking host metrics…");
  return (
    <View className="flex-row flex-wrap items-center gap-2">
      <AppText className="text-xs">{details}</AppText>
      <Button
        size="compact"
        label={gt("Refresh metrics")}
        onPress={() => appAtomRegistry.refresh(atom)}
      />
    </View>
  );
}
