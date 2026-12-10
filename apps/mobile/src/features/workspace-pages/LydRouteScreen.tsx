import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthPersonalAssistantScope,
  WS_METHODS,
  type AssistantAction,
  type AssistantState,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Switch, View } from "react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { SettingsScreen } from "../settings/components/SettingsScreen";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "lyd:request",
  tag: WS_METHODS.lydRequest,
});
async function request(environmentId: EnvironmentId, action: AssistantAction) {
  const result = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input: { action } },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

export function LydRouteScreen() {
  const gt = useGT(),
    { environments } = useEnvironments();
  const connected = environments.filter((e) => e.connection.phase === "connected");
  const [selected, setSelected] = useState<EnvironmentId | null>(null);
  const environment =
    connected.find((e) => e.environmentId === selected) ??
    (connected.length === 1 && selected === null ? connected[0] : undefined);
  return (
    <SettingsScreen title={gt("Lyd")}>
      <ScreenScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-4 pb-8 pt-4"
      >
        <View className="items-center gap-3 py-5">
          <View className="size-16 items-center justify-center rounded-full bg-foreground">
            <SymbolView name="ellipsis.bubble" size={32} tintColorClassName="accent-screen" />
          </View>
          <AppText className="text-3xl font-t3-medium">{gt("Lyd")}</AppText>
        </View>
        {environment ? (
          <>
            {connected.length === 1 ? (
              <AppText className="text-center text-foreground-muted">{environment.label}</AppText>
            ) : (
              <Button
                size="compact"
                label={environment.label}
                accessibilityLabel={gt("Change Lyd server")}
                onPress={() => setSelected(null)}
              />
            )}
            <Conversation
              key={environment.environmentId}
              environmentId={environment.environmentId}
            />
          </>
        ) : (
          <>
            <AppText>
              {connected.length
                ? gt("Choose the VPS that hosts your assistant.")
                : gt("Connect your VPS in Environments to open Lyd.")}
            </AppText>
            {connected.map((e) => (
              <Button
                key={e.environmentId}
                label={e.label}
                onPress={() => setSelected(e.environmentId)}
              />
            ))}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
function Conversation({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT(),
    focused = useIsFocused(),
    allowed = useEnvironmentScope(environmentId, AuthPersonalAssistantScope),
    denied = useEnvironmentScopeDenied(environmentId, AuthPersonalAssistantScope);
  const [state, setState] = useState<AssistantState | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [draft, setDraft] = useState(""),
    [notify, setNotify] = useState(false);
  const [page, setPage] = useState<{ before?: number }>({});
  const { before } = page;
  const alive = useRef(false),
    locked = useRef(false),
    readVersion = useRef(0),
    messageId = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ignore outstanding VPS replies after this screen unmounts.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll the selected VPS page while the screen is focused and cancel its timer when leaving.
  useEffect(() => {
    if (!focused || !allowed) return;
    let current = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      const version = readVersion.current;
      if (!locked.current) {
        await request(environmentId, { kind: "state", ...page })
          .then((next) => {
            if (current && version === readVersion.current) {
              setState(next);
              setError("");
            }
          })
          .catch((error: unknown) => {
            if (current && version === readVersion.current)
              setError(error instanceof Error ? error.message : gt("Could not reach Lyd."));
          });
      }
      if (current && page.before === undefined) timer = setTimeout(() => void read(), 8000);
    }
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [environmentId, allowed, focused, page, gt]);
  async function act(action: AssistantAction) {
    if (locked.current) return;
    locked.current = true;
    readVersion.current++;
    setBusy(true);
    setError("");
    await request(environmentId, action)
      .then((next) => {
        if (!alive.current) return;
        setState(next);
        setPage((previous) => (previous.before === undefined ? previous : {}));
        if (action.kind === "send") {
          messageId.current = null;
          setDraft("");
        }
      })
      .catch((error: unknown) => {
        if (alive.current)
          setError(error instanceof Error ? error.message : gt("Could not reach Lyd."));
      })
      .finally(() => {
        locked.current = false;
        if (alive.current) setBusy(false);
      });
  }
  if (!allowed)
    return (
      <AppText>
        {denied
          ? gt(
              "Create a pairing link with the Personal Lyd assistant permission on your VPS and pair this device to use Lyd.",
            )
          : gt("Checking assistant access…")}
      </AppText>
    );
  return (
    <>
      {Boolean(error) && <AppText accessibilityRole="alert">{error}</AppText>}
      {!state && !error && (
        <View accessibilityLiveRegion="polite" className="items-center justify-center gap-4 py-12">
          <ActivityIndicator size="large" color="#8279BD" />
          <AppText className="text-lg font-t3-medium">{gt("Opening your conversation")}</AppText>
        </View>
      )}
      {(state ? !state.running : Boolean(error)) && (
        <Button
          disabled={busy}
          label={gt("Connect Lyd on this VPS")}
          onPress={() => void act({ kind: "connect" })}
        />
      )}
      {state?.older && state.tasks[0] && (
        <Button
          disabled={busy}
          label={gt("Earlier messages")}
          onPress={() => {
            const first = state.tasks[0];
            if (first) setPage({ before: first.seq });
          }}
        />
      )}
      {before !== undefined && <Button label={gt("Latest messages")} onPress={() => setPage({})} />}
      {state?.tasks.map((task) => (
        <View key={task.id} className="gap-3">
          <View className="ml-8 self-end rounded-2xl bg-secondary px-4 py-3">
            <AppText selectable>{task.prompt}</AppText>
          </View>
          <View className="mr-4 gap-1">
            <AppText className="font-t3-medium">{gt("Lyd")}</AppText>
            <AppText selectable>
              {task.answer ||
                (task.status === "queued"
                  ? gt("Queued")
                  : task.status === "running"
                    ? gt("Working…")
                    : task.status === "failed"
                      ? gt("Task failed")
                      : gt("Waiting for a response"))}
            </AppText>
          </View>
        </View>
      ))}
      {state?.running && (
        <>
          <AppTextInput
            accessibilityLabel={gt("Message Lyd")}
            placeholder={gt("Message Lyd")}
            maxLength={16000}
            multiline
            editable={!busy}
            value={draft}
            onChangeText={(text) => {
              messageId.current = null;
              setDraft(text);
            }}
          />
          {state.phone && (
            <View className="flex-row items-center gap-3">
              <Switch
                accessibilityLabel={gt("Notify me when done")}
                value={notify}
                onValueChange={setNotify}
              />
              <AppText>{gt("Notify me when done")}</AppText>
            </View>
          )}
          <Button
            label={gt("Send")}
            tone="contrast"
            disabled={busy || !draft.trim()}
            onPress={() => {
              const id = messageId.current ?? uuidv4();
              messageId.current = id;
              void act({
                kind: "send",
                id,
                prompt: draft.trim(),
                notify: state.phone && notify,
              });
            }}
          />
        </>
      )}
      {Boolean(error) && <Button label={gt("Refresh")} onPress={() => setPage({ ...page })} />}
    </>
  );
}
