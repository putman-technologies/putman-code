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
              {error && <AppText>{error}</AppText>}
            </View>
          );
        })}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
