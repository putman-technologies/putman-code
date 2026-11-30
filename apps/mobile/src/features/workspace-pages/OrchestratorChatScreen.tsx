import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { ao } from "../../state/agentOrchestrator";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { SettingsScreen } from "../settings/components/SettingsScreen";

export function OrchestratorChatScreen({
  route,
}: StaticScreenProps<{ environmentId: string; projectId: string; sessionId: string }>) {
  const gt = useGT(),
    { environmentId, projectId, sessionId } = route.params;
  const project = useProjects().find(
    (p) => p.environmentId === environmentId && p.id === projectId,
  );
  const { environments } = useEnvironments();
  if (
    project &&
    environments.find((e) => e.environmentId === environmentId)?.serverConfig?.environment
      .capabilities.agentOrchestratorChat
  )
    return (
      <Conversation key={JSON.stringify(route.params)} project={project} sessionId={sessionId} />
    );
  return (
    <SettingsScreen title={gt("Session chat")}>
      <AppText>{gt("Connect to the project’s server to open this conversation.")}</AppText>
    </SettingsScreen>
  );
}
function Conversation({ project, sessionId }: { project: EnvironmentProject; sessionId: string }) {
  const gt = useGT(),
    { environmentId, id: projectId } = project,
    locked = useRef(false);
  const [before, setBefore] = useState<number>(),
    [draft, setDraft] = useState(""),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const atom = (before ? ao.history : ao.latest)({
    environmentId,
    input: { projectId, sessionId, ...(before ? { before } : {}) },
  });
  const result = useAtomValue(atom),
    data = result._tag === "Success" ? result.value : null;
  async function send() {
    if (locked.current || !draft.trim()) return;
    locked.current = true;
    setPending(true);
    setError("");
    try {
      const reply = await runAtomCommand(
        appAtomRegistry,
        ao.act,
        {
          environmentId,
          input: { projectId, action: { kind: "message", sessionId, text: draft.trim() } },
        },
        { reportFailure: false },
      );
      if (reply._tag === "Failure") throw squashAtomCommandFailure(reply);
      setDraft("");
      setBefore(undefined);
      appAtomRegistry.refresh(ao.latest({ environmentId, input: { projectId, sessionId } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Check the conversation before sending again."));
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return (
    <SettingsScreen title={data?.name || gt("Session chat")}>
      <ScreenScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4">
        <View className="flex-row items-center justify-between">
          <AppText>{data?.status}</AppText>
          <Button
            label={gt("Refresh")}
            size="compact"
            onPress={() => appAtomRegistry.refresh(atom)}
          />
        </View>
        {result._tag === "Initial" && <AppText>{gt("Loading conversation…")}</AppText>}
        {result._tag === "Failure" && (
          <AppText accessibilityRole="alert">{String(squashAtomCommandFailure(result))}</AppText>
        )}
        {data?.before ? (
          <Button
            label={gt("Earlier messages")}
            onPress={() => setBefore(data.before ?? undefined)}
          />
        ) : null}
        {before ? (
          <Button label={gt("Latest messages")} onPress={() => setBefore(undefined)} />
        ) : null}
        {data && !data.messages.length && (
          <AppText>{gt("No messages in this part of the conversation.")}</AppText>
        )}
        {data?.messages.map((m) => (
          <View
            key={m.sequence}
            className={m.role === "user" ? "ml-6 rounded-xl bg-secondary p-3" : "py-1"}
          >
            <AppText className="font-t3-medium">
              {m.role === "user" ? gt("You") : m.role === "assistant" ? data.name : m.role}
            </AppText>
            <AppText selectable>{m.text}</AppText>
          </View>
        ))}
        {error && <AppText accessibilityRole="alert">{error}</AppText>}
        <AppTextInput
          multiline
          editable={!pending}
          accessibilityLabel={gt("Message")}
          placeholder={gt("Message this session…")}
          maxLength={8000}
          value={draft}
          onChangeText={setDraft}
        />
        <Button
          label={pending ? gt("Sending…") : gt("Send")}
          disabled={pending || !draft.trim() || !data}
          onPress={() => void send()}
        />
      </ScreenScrollView>
    </SettingsScreen>
  );
}
