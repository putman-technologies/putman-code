import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { Pressable, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ao } from "../../state/agentOrchestrator";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { openSettings } from "../settings/settings-navigation";

export function SessionLinks() {
  const { environments } = useEnvironments();
  return (
    <>
      {environments
        .filter(
          (e) =>
            e.connection.phase === "connected" &&
            e.serverConfig?.environment.capabilities.agentOrchestratorChat,
        )
        .map((e) => (
          <SessionGroups key={e.environmentId} environmentId={e.environmentId} />
        ))}
    </>
  );
}
function SessionGroups({ environmentId }: { environmentId: EnvironmentId }) {
  const nav = useNavigation(),
    projects = useProjects(),
    result = useAtomValue(ao.directory({ environmentId, input: {} }));
  if (result._tag !== "Success") return null;
  return projects
    .filter((p) => p.environmentId === environmentId)
    .map((project) => {
      const rows = result.value.filter((s) => s.projectId === project.id);
      if (!rows.length) return null;
      return (
        <View key={project.id} className="gap-1 px-3 py-2">
          <AppText className="font-t3-medium">{project.title}</AppText>
          {rows.map((s) => (
            <Pressable
              accessibilityRole="button"
              key={s.id}
              onPress={() =>
                openSettings(nav, "SettingsOrchestratorChat", {
                  environmentId,
                  projectId: project.id,
                  sessionId: s.id,
                })
              }
              className="ml-1 flex-row items-center gap-2 rounded-lg px-2 py-2 active:bg-secondary"
            >
              <SymbolView name={s.role === "orchestrator" ? "terminal" : "robot"} size={16} />
              <View className="flex-1">
                <AppText numberOfLines={1}>{s.name}</AppText>
                {s.agent && <AppText className="text-xs">{s.agent}</AppText>}
              </View>
              <AppText className="text-xs">{s.status}</AppText>
            </Pressable>
          ))}
        </View>
      );
    });
}
