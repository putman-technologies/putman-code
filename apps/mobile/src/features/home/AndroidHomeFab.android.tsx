import { use, useCallback, useRef, useState, type ComponentProps } from "react";
import {
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { ScrollComposeButton } from "../../components/ScrollComposeButton.android";
import {
  androidHomeFabPosition,
  type AndroidHomeFabLayout as SharedAndroidHomeFabLayout,
} from "./AndroidHomeFab.shared";
import { useWorkspaceState } from "../../state/workspace";
import { FabScrollContext, FabSuppressionContext, FabTopContext } from "./FabScrollContext";
import { updateFabScroll } from "./fab-scroll";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
} from "../layout/workspace/WorkspaceTabsContext";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

export function AndroidHomeFabLayout(props: ComponentProps<typeof SharedAndroidHomeFabLayout>) {
  const insets = useSafeAreaInsets();
  const { appearance } = useAppearancePreferences();
  const { fontScale } = useWindowDimensions();
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
  const { state } = useWorkspaceState();
  const [expanded, setExpanded] = useState(true);
  const { fabSize } = useAndroidControlSizing();
  const paneWidth = props.paneWidth ?? layoutWidth;
  const workspace = useWorkspaceTabControls();
  const keyboardVisible = useSoftKeyboardShowing();
  const scrollState = useRef({ anchor: 0, expanded: true });
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const next = updateFabScroll(
      scrollState.current,
      contentOffset.y,
      contentSize.height - layoutMeasurement.height,
    );
    if (next.expanded !== scrollState.current.expanded) setExpanded(next.expanded);
    scrollState.current = next;
  };

  const parentAcquireSuppression = use(FabSuppressionContext);
  const [suppressedCount, setSuppressedCount] = useState(0);
  const acquireSuppression = useCallback(() => {
    let released = false;
    setSuppressedCount((count) => count + 1);
    return () => {
      if (released) return;
      released = true;
      setSuppressedCount((count) => Math.max(0, count - 1));
    };
  }, []);
  const suppressionContext = props.disabled ? parentAcquireSuppression : acquireSuppression;

  const active = !props.disabled;
  // A split view puts New thread in the rail, so the sidebar's list has no FAB.
  const fabActive = active && suppressedCount === 0 && !props.sidebar && state.hasConnections;
  const showFab = fabActive && !keyboardVisible && paneWidth !== null;
  const fabPosition = androidHomeFabPosition(insets.bottom, props.sidebar);
  const bottomClearance = Math.max(
    workspace?.bottomClearance ?? 0,
    fabPosition.bottom + fabSize + 16,
  );
  const context = fabActive && workspace ? { ...workspace, bottomClearance } : workspace;
  const fabTop = fabActive ? fabPosition.bottom + fabSize : undefined;
  const contentInsets =
    active && props.reserveSafeAreaBottom && fabActive
      ? { ...insets, bottom: Math.max(insets.bottom, fabPosition.bottom + fabSize) }
      : insets;

  // Remount only the FAB when its font or pane changes to clear the cached expanded width.
  return (
    <View className="flex-1" onLayout={(event) => setLayoutWidth(event.nativeEvent.layout.width)}>
      <WorkspaceTabsContext value={context}>
        <FabScrollContext value={onScroll}>
          <FabTopContext value={fabTop}>
            <FabSuppressionContext value={suppressionContext}>
              <SafeAreaInsetsContext value={contentInsets}>{props.children}</SafeAreaInsetsContext>
            </FabSuppressionContext>
          </FabTopContext>
        </FabScrollContext>
      </WorkspaceTabsContext>
      {showFab ? (
        <ScrollComposeButton
          key={`${appearance.baseFontSize}:${fontScale}:${paneWidth}`}
          size={fabSize}
          expanded={expanded}
          onPress={props.onStartNewTask}
          className="absolute"
          style={fabPosition}
        />
      ) : null}
    </View>
  );
}
