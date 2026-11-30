import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { isTasksNavigationUrl, linearBoardUrl } from "@t3tools/shared/linearBoard";
import * as SecureStore from "expo-secure-store";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { WebView } from "react-native-webview";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { openSettings } from "../settings/settings-navigation";

const key = "putmancode.linear-board";
export function WorkspacePageRail() {
  const gt = useGT(),
    nav = useNavigation(),
    insets = useSafeAreaInsets();
  const links: {
    name: AppSymbolName;
    label: string;
    onPress: () => void;
  }[] = [
    {
      name: "terminal",
      label: gt("Orchestrator"),
      onPress: () => openSettings(nav, "SettingsOrchestrator"),
    },
    {
      name: "server.rack",
      label: gt("Server Status"),
      onPress: () => openSettings(nav, "SettingsServerStatus"),
    },
    {
      name: "brain",
      label: gt("Second Brain"),
      onPress: () => openSettings(nav, "SettingsSecondBrain"),
    },
    {
      name: "ellipsis.bubble",
      label: gt("Open Lyd"),
      onPress: () => openSettings(nav, "SettingsLyd"),
    },
    {
      name: "square.split.2x1",
      label: gt("Tasks"),
      onPress: () => openSettings(nav, "SettingsLinearBoard"),
    },
  ];
  return (
    <View
      accessibilityRole="toolbar"
      className="w-12 items-center gap-1 border-r border-input-border bg-screen"
      style={{ paddingTop: insets.top + 6 }}
    >
      {links.map((link) => (
        <Pressable
          key={link.label}
          accessibilityRole="button"
          accessibilityLabel={link.label}
          onPress={link.onPress}
          className="size-11 items-center justify-center rounded-xl active:bg-secondary"
        >
          <SymbolView name={link.name} size={21} tintColorClassName="accent-foreground" />
        </Pressable>
      ))}
    </View>
  );
}
export function LinearBoardRouteScreen() {
  const gt = useGT();
  const route = useRoute<RouteProp<{ Board: { board?: string } | undefined }, "Board">>();
  const incoming = linearBoardUrl(route.params?.board ?? "");
  const [board, setBoard] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the device's pinned board from SecureStore.
  useEffect(() => {
    let current = true;
    SecureStore.getItemAsync(key)
      .then((value) => {
        if (!current) return;
        const saved = linearBoardUrl(value ?? "");
        setBoard(saved);
        setDraft(incoming ?? saved ?? "");
        setEditing(Boolean(incoming));
      })
      .catch(() => {
        if (current) setError(gt("Could not load the saved board."));
      })
      .finally(() => {
        if (current) setReady(true);
      });
    return () => {
      current = false;
    };
  }, [incoming, gt]);

  async function save() {
    const url = linearBoardUrl(draft);
    if (!url) {
      setError(gt("Paste an HTTPS board link from linear.app."));
      return;
    }
    try {
      await SecureStore.setItemAsync(key, url);
      setBoard(url);
      setError("");
      setEditing(false);
    } catch {
      setError(gt("Could not save the board on this device."));
    }
  }

  return (
    <SettingsScreen
      title={gt("Tasks")}
      actions={
        board && !editing
          ? [
              {
                accessibilityLabel: gt("Change board"),
                icon: "pencil",
                onPress: () => {
                  setDraft(board);
                  setError("");
                  setEditing(true);
                },
              },
            ]
          : undefined
      }
    >
      {!ready ? (
        <AppActivityIndicator />
      ) : board && !editing ? (
        <BoardView key={board} url={board} />
      ) : (
        <ScreenScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4">
          <AppText>{gt("Linear board URL")}</AppText>
          <AppTextInput
            value={draft}
            onChangeText={setDraft}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            accessibilityLabel={gt("Linear board URL")}
            placeholder="https://linear.app/…"
          />
          {Boolean(error) && <AppText accessibilityRole="alert">{error}</AppText>}
          <Button label={gt("Save and open")} onPress={() => void save()} />
          {board && <Button label={gt("Cancel")} onPress={() => setEditing(false)} />}
        </ScreenScrollView>
      )}
    </SettingsScreen>
  );
}

function BoardView({ url }: { url: string }) {
  const gt = useGT();
  const [uri, setUri] = useState(url);
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <View className="flex-1 items-center justify-center gap-4">
        <AppText accessibilityRole="alert">{gt("Could not load the board.")}</AppText>
        <Button
          label={gt("Retry")}
          onPress={() => {
            setUri(url);
            setFailed(false);
          }}
        />
      </View>
    );
  return (
    <WebView
      source={{ uri }}
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) => isTasksNavigationUrl(request.url)}
      onOpenWindow={({ nativeEvent }) => {
        if (isTasksNavigationUrl(nativeEvent.targetUrl)) setUri(nativeEvent.targetUrl);
      }}
      onError={() => setFailed(true)}
      onContentProcessDidTerminate={() => setFailed(true)}
      onRenderProcessGone={() => setFailed(true)}
      allowsBackForwardNavigationGestures
      allowsLinkPreview={false}
      allowFileAccess={false}
      mixedContentMode="never"
      startInLoadingState
      style={{ flex: 1 }}
    />
  );
}
