import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { linearBoardUrl } from "@t3tools/shared/linearBoard";
import * as SecureStore from "expo-secure-store";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Linking, Pressable, View } from "react-native";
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
  function configure() {
    openSettings(nav, "SettingsLinearBoard");
  }
  async function openBoard() {
    try {
      const url = linearBoardUrl((await SecureStore.getItemAsync(key)) ?? "");
      if (url) {
        await Linking.openURL(url);
        return;
      }
    } catch {
      /* The editor also offers a retry when the browser is unavailable. */
    }
    configure();
  }
  const links: {
    name: AppSymbolName;
    label: string;
    onPress: () => void;
    onLongPress?: () => void;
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
      label: gt("Linear board"),
      onPress: () => void openBoard(),
      onLongPress: configure,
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
          accessibilityHint={link.onLongPress ? gt("Long press to change your board") : undefined}
          onPress={link.onPress}
          onLongPress={link.onLongPress}
          className="size-11 items-center justify-center rounded-xl active:bg-secondary"
        >
          <SymbolView name={link.name} size={21} tintColorClassName="accent-foreground" />
        </Pressable>
      ))}
    </View>
  );
}
export function LinearBoardRouteScreen() {
  const gt = useGT(),
    route = useRoute<RouteProp<{ Board: { board?: string } | undefined }, "Board">>();
  const incoming = linearBoardUrl(route.params?.board ?? "");
  const [draft, setDraft] = useState(incoming ?? ""),
    [error, setError] = useState(""),
    [ready, setReady] = useState(false);
  useEffect(() => {
    let current = true;
    SecureStore.getItemAsync(key)
      .then((saved) => {
        if (current) setDraft(incoming ?? saved ?? "");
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
      await Linking.openURL(url);
      setError("");
    } catch {
      setError(gt("Could not save or open the board on this device."));
    }
  }
  return (
    <SettingsScreen title={gt("Linear board")}>
      <ScreenScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4">
        <AppText>{gt("Pin your Linear board")}</AppText>
        <AppTextInput
          value={draft}
          onChangeText={setDraft}
          editable={ready}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          accessibilityLabel={gt("Linear board URL")}
          placeholder="https://linear.app/…"
        />
        {Boolean(error) && <AppText accessibilityRole="alert">{error}</AppText>}
        <Button label={gt("Save and open")} disabled={!ready} onPress={() => void save()} />
      </ScreenScrollView>
    </SettingsScreen>
  );
}
