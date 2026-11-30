import { useNavigation } from "@react-navigation/native";
import { openSettings } from "../settings/settings-navigation";
import { ao } from "../../state/agentOrchestrator";
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { WS_METHODS, type AgentOrchestratorAction } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Linking, View } from "react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { appAtomRegistry } from "../../state/atom-registry";
import { SettingsScreen } from "../settings/components/SettingsScreen";

const act = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "ao:act",
  tag: WS_METHODS.agentOrchestratorAct,
});
const browse = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  tag: WS_METHODS.agentOrchestratorOverview,
  label: "ao:overview",
  staleTimeMs: 0,
});
const projectKey = (project: EnvironmentProject) =>
  JSON.stringify([project.environmentId, project.id]);

export function OrchestratorRouteScreen() {
  const gt = useGT();
  const projects = useProjects().filter((p) => !p.isScratch);
  const { environments } = useEnvironments();
  const [selected, setSelected] = useState("");
  const project = projects.find((p) => projectKey(p) === selected) ?? projects[0];
  return (
    <SettingsScreen title={gt("Orchestrator")}>
      <ScreenScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4">
        {project ? (
          <>
            <View className="flex-row flex-wrap gap-2">
              {projects.map((p) => (
                <Button
                  key={projectKey(p)}
                  tone={p === project ? "contrast" : "secondary"}
                  size="compact"
                  label={[
                    p.title,
                    environments.length > 1
                      ? environments.find((e) => e.environmentId === p.environmentId)?.label
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={() => setSelected(projectKey(p))}
                />
              ))}
            </View>
            {environments.find((e) => e.environmentId === project.environmentId)?.serverConfig
              ?.environment.capabilities.agentOrchestrator ? (
              <Entries key={projectKey(project)} project={project} />
            ) : (
              <AppText>
                {gt(
                  "Connect to a PutmanCode server with Agent Orchestrator support to open this project.",
                )}
              </AppText>
            )}
          </>
        ) : (
          <AppText>{gt("Add a project to start an orchestrator session.")}</AppText>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
function Entries({ project }: { project: EnvironmentProject }) {
  const nav = useNavigation();
  const { environments } = useEnvironments();
  const supportsChat = environments.find((e) => e.environmentId === project.environmentId)
    ?.serverConfig?.environment.capabilities.agentOrchestratorChat;
  const gt = useGT();
  const atom = browse({ environmentId: project.environmentId, input: { projectId: project.id } });
  const result = useAtomValue(atom);
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState<{
    name: string;
    previous: ReadonlySet<string>;
  } | null>(null);
  const sessions = result._tag === "Success" ? result.value.sessions : [];
  const appeared =
    uncertain &&
    sessions.find(
      (s) =>
        s.role === "orchestrator" && s.name === uncertain.name && !uncertain.previous.has(s.id),
    );
  async function submit(action: AgentOrchestratorAction) {
    if (locked.current) return;
    locked.current = true;
    setUncertain(null);
    setPending(true);
    setError("");
    try {
      const reply = await runAtomCommand(
        appAtomRegistry,
        act,
        { environmentId: project.environmentId, input: { projectId: project.id, action } },
        { reportFailure: false },
      );
      if (reply._tag === "Failure") throw squashAtomCommandFailure(reply);
      if (action.kind === "start") {
        setName("");
        setBrief("");
      }
    } catch (e) {
      if (action.kind === "start")
        setUncertain({ name: action.name.trim(), previous: new Set(sessions.map((s) => s.id)) });
      setError(
        e instanceof Error
          ? e.message
          : gt("The request failed. Refresh sessions before retrying."),
      );
    } finally {
      locked.current = false;
      setPending(false);
      appAtomRegistry.refresh(atom);
      if (supportsChat)
        appAtomRegistry.refresh(ao.directory({ environmentId: project.environmentId, input: {} }));
    }
  }
  const readError = result._tag === "Failure" ? squashAtomCommandFailure(result) : undefined;
  return (
    <>
      <View className="flex-row items-center justify-between">
        <AppText className="text-lg font-t3-medium">{gt("Sessions")}</AppText>
        <Button
          label={gt("Refresh")}
          disabled={pending}
          size="compact"
          onPress={() => appAtomRegistry.refresh(atom)}
        />
      </View>
      {result._tag === "Initial" ? (
        <AppText>{gt("Loading sessions…")}</AppText>
      ) : result._tag === "Failure" ? (
        <>
          <AppText accessibilityRole="alert">
            {readError instanceof Error
              ? readError.message
              : gt("Check the server connection and PutmanCode version.")}
          </AppText>
          <Button
            label={gt("Server setup guide")}
            onPress={() =>
              void Linking.openURL(
                "https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.15.8/docs/self-hosted-remote.md",
              ).catch(() => setError(gt("Could not open the setup guide.")))
            }
          />
        </>
      ) : !result.value.registered ? (
        <Button
          disabled={pending}
          label={gt("Register project")}
          onPress={() => void submit({ kind: "register" })}
        />
      ) : (
        <>
          {result.value.sessions.length === 0 && (
            <AppText>{gt("No active sessions in this project.")}</AppText>
          )}
          {result.value.sessions.map((s) => (
            <View key={s.id} className="gap-1 border-b border-input-border py-3">
              {supportsChat ? (
                <Button
                  label={s.name}
                  size="compact"
                  onPress={() =>
                    openSettings(nav, "SettingsOrchestratorChat", {
                      environmentId: project.environmentId,
                      projectId: project.id,
                      sessionId: s.id,
                    })
                  }
                />
              ) : (
                <AppText className="font-t3-medium">{s.name}</AppText>
              )}
              {s.pullRequests.map((pr) => (
                <AppText key={pr.number}>
                  {["PR #" + pr.number, pr.ci, pr.review].filter(Boolean).join(" · ")}
                </AppText>
              ))}
              <AppText>{[s.role, s.status, s.branch].filter(Boolean).join(" · ")}</AppText>
            </View>
          ))}
          <AppText className="pt-4 text-lg font-t3-medium">
            {gt("New orchestrator session")}
          </AppText>
          <AppTextInput
            maxLength={100}
            editable={!pending}
            accessibilityLabel={gt("Session name")}
            placeholder={gt("Session name")}
            value={name}
            onChangeText={setName}
          />
          <AppTextInput
            multiline
            maxLength={8000}
            editable={!pending}
            accessibilityLabel={gt("Task brief")}
            placeholder={gt("Task brief")}
            value={brief}
            onChangeText={setBrief}
          />
          <Button
            disabled={
              pending ||
              Boolean(appeared && name.trim() === appeared.name) ||
              !name.trim() ||
              !brief.trim()
            }
            label={pending ? gt("Starting session…") : gt("Start orchestrator")}
            onPress={() => void submit({ kind: "start", name, prompt: brief })}
          />
        </>
      )}
      {appeared ? (
        <AppText>
          {gt(
            "A new session named {name} appeared. Open its conversation to check the task brief.",
            { name: appeared.name },
          )}
        </AppText>
      ) : (
        Boolean(error) && <AppText accessibilityRole="alert">{error}</AppText>
      )}
    </>
  );
}
