import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  resolveStatusPanelPresence,
  STATUS_PANEL_NARROW_MEDIA_QUERY,
  statusPanelToggleAction,
} from "./statusPanelLayout";
import {
  statusPanelWindowKey,
  useStatusPanelCollapsed,
  useStatusPanelStore,
} from "./statusPanelStore";

/** What the status toggle shows: pressed, unpressed, or disabled because the window is narrow. */
export type StatusPanelToggleState = "visible" | "hidden" | "narrow";

/**
 * Whether the thread status panel shows in this window, and its toggle. The choice to hide it is
 * kept per window: the main window shares one, each thread pop-out keeps its own.
 */
export function useThreadStatusPanel(input: {
  readonly enabled: boolean;
  readonly poppedOutThreadKey: string | null;
  readonly workspacePanelOpen: boolean;
  readonly closeWorkspacePanel: () => void;
}): {
  readonly visible: boolean;
  readonly toggleState: StatusPanelToggleState | undefined;
  readonly toggle: () => void;
} {
  const windowKey = statusPanelWindowKey(input.poppedOutThreadKey);
  const collapsed = useStatusPanelCollapsed(windowKey);
  const narrow = useMediaQuery(STATUS_PANEL_NARROW_MEDIA_QUERY);
  const presence = resolveStatusPanelPresence({
    collapsed,
    narrow,
    workspacePanelOpen: input.workspacePanelOpen,
  });
  const toggle = useStableCallback(() => {
    const { setCollapsed } = useStatusPanelStore.getState();
    switch (statusPanelToggleAction(presence)) {
      case "collapse":
        setCollapsed(windowKey, true);
        return;
      case "expand":
        setCollapsed(windowKey, false);
        return;
      case "close-workspace-panel":
        setCollapsed(windowKey, false);
        input.closeWorkspacePanel();
        return;
      case "none":
        return;
    }
  });
  return {
    visible: input.enabled && presence.visible,
    toggleState: !input.enabled
      ? undefined
      : presence.visible
        ? "visible"
        : presence.hiddenReason === "narrow"
          ? "narrow"
          : "hidden",
    toggle,
  };
}
