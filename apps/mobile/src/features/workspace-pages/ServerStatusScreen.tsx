import { useAtomValue } from "@effect/atom-react";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { Button } from "../../components/ui/Button";
import { appAtomRegistry } from "../../state/atom-registry";
import type { EnvironmentId } from "@t3tools/contracts";
import { serverEnvironment } from "../../state/server";
import { formatBytes } from "../../lib/formatBytes";
import { useAppActive } from "../../lib/appState";
import {
  connectionStatusTitle,
  connectionErrorText,
  upstreamRuntimeWarning,
} from "@t3tools/client-runtime/connection";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironments } from "../../state/environments";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { SettingsScreen } from "../settings/components/SettingsScreen";

const HOST_RESOURCES_REFRESH_MS = 15_000;

export function ServerStatusScreen() {
  const gt = useGT(),
    m = useMessages();
  const { isReady, environments } = useEnvironments();
  const retryEnvironment = useRetryEnvironment();
  const navigation = useNavigation();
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
            error = connectionErrorText(e.connection, m),
            runtimeWarning = upstreamRuntimeWarning(e, m);
          return (
            <View key={e.environmentId} className="gap-1 rounded-xl border border-input-border p-3">
              <AppText className="font-t3-medium">{e.label}</AppText>
              <AppText>{connectionStatusTitle(e.connection, m)}</AppText>
              {d && (
                <AppText>
                  {[d.platform.os, d.platform.arch, d.serverVersion].filter(Boolean).join(" · ")}
                </AppText>
              )}
              {runtimeWarning && (
                <View className="gap-0.5">
                  <AppText className="font-t3-medium text-warning-foreground">
                    {runtimeWarning.title}
                  </AppText>
                  <AppText textRole="footnote">{runtimeWarning.reason}</AppText>
                </View>
              )}
              {e.connection.phase === "connected" && (
                <HostResources environmentId={e.environmentId} />
              )}
              {error && <AppText>{error}</AppText>}
              <View className="mt-2 flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  icon="arrow.clockwise"
                  label={gt("Reconnect")}
                  onPress={() => void retryEnvironment(e.environmentId)}
                />
                <Button
                  size="compact"
                  tone="text"
                  icon="gearshape"
                  label={gt("Open in Settings")}
                  onPress={() =>
                    navigation.navigate("SettingsEnvironmentDetail", {
                      environmentId: e.environmentId,
                    })
                  }
                />
              </View>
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
  const active = useAppActive();
  useFocusEffect(() => {
    if (!active) return;
    const timer = setInterval(() => appAtomRegistry.refresh(atom), HOST_RESOURCES_REFRESH_MS);
    return () => clearInterval(timer);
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
