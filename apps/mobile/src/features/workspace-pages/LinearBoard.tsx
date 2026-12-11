import { useRoute, type RouteProp } from "@react-navigation/native";
import { isTasksNavigationUrl, linearBoardUrl } from "@t3tools/shared/linearBoard";
import * as SecureStore from "expo-secure-store";
import { useGT } from "gt-react-native";
import { use, useEffect, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";

const key = "putmancode.linear-board";
/** The Tasks tab, and the same page opened from a Linear link. */
export function LinearBoardRouteScreen(props: { readonly workspace?: boolean }) {
  const gt = useGT();
  const route = useRoute<RouteProp<{ Board: { board?: string } | undefined }, "Board">>();
  // A hidden iOS tab slot builds only its header; the board's WebView waits until it shows.
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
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
      workspaceRoot={props.workspace}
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
      {headerOnly ? null : !ready ? (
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
