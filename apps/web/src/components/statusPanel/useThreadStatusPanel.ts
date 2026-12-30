import type { ScopedThreadRef } from "@t3tools/contracts";
import { useLayoutEffect } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  statusPanelWindowKey,
  useStatusPanelCollapsed,
  useStatusPanelStore,
} from "./statusPanelStore";

/** Windows narrower than this keep the chat's width: the panel opens on Status only when asked. */
const STATUS_PANEL_NARROW_MEDIA_QUERY = "(max-width: 1099px)";

/** What the status toggle shows: pressed while the panel shows the Status tab. */
export type StatusPanelToggleState = "visible" | "hidden";

/**
 * The right panel's pinned Status tab for a server thread. A thread's panel opens on it by
 * default in a wide window, unless the user closed the panel there last; that choice is kept per
 * window, as the main window and each thread pop-out keep their own.
 */
export function useThreadStatusPanel(input: {
  /** The thread whose panel has a Status tab; null for drafts and side chats. */
  readonly threadRef: ScopedThreadRef | null;
  readonly poppedOutThreadKey: string | null;
}): {
  readonly openByDefault: boolean;
  /** Records an explicit open or close of the whole panel as this window's default. */
  readonly rememberPanelChoice: (open: boolean) => void;
} {
  const { threadRef } = input;
  const windowKey = statusPanelWindowKey(input.poppedOutThreadKey);
  const closedByUser = useStatusPanelCollapsed(windowKey);
  const narrow = useMediaQuery(STATUS_PANEL_NARROW_MEDIA_QUERY);
  const openByDefault = !closedByUser && !narrow;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the Status tab the panel already draws so closing and moving tabs keep it; the panel store cannot tell a server thread from the draft that shares its key
  useLayoutEffect(() => {
    if (threadRef) useRightPanelStore.getState().ensureStatusSurface(threadRef, openByDefault);
  }, [threadRef, openByDefault]);
  const rememberPanelChoice = useStableCallback((open: boolean) => {
    if (threadRef) useStatusPanelStore.getState().setCollapsed(windowKey, !open);
  });
  return { openByDefault, rememberPanelChoice };
}
