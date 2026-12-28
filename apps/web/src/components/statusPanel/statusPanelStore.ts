import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";

/** The main window's key; a thread pop-out uses `statusPanelWindowKey(threadKey)`. */
export const MAIN_WINDOW_STATUS_PANEL_KEY = "main";

export const statusPanelWindowKey = (poppedOutThreadKey: string | null) =>
  poppedOutThreadKey === null ? MAIN_WINDOW_STATUS_PANEL_KEY : `popout:${poppedOutThreadKey}`;

interface StatusPanelStoreState {
  /** Windows whose status panel the user hid. A window not listed shows it. */
  collapsedByWindow: Record<string, true>;
  setCollapsed: (windowKey: string, collapsed: boolean) => void;
}

export const useStatusPanelStore = create<StatusPanelStoreState>()(
  persist(
    (set) => ({
      collapsedByWindow: {},
      setCollapsed: (windowKey, collapsed) =>
        set((state) => {
          if ((state.collapsedByWindow[windowKey] === true) === collapsed) return state;
          const { [windowKey]: _removed, ...rest } = state.collapsedByWindow;
          return { collapsedByWindow: collapsed ? { ...rest, [windowKey]: true } : rest };
        }),
    }),
    {
      name: "putmancode:status-panel:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ collapsedByWindow: state.collapsedByWindow }),
    },
  ),
);

export function useStatusPanelCollapsed(windowKey: string): boolean {
  return useStatusPanelStore((state) => state.collapsedByWindow[windowKey] === true);
}
