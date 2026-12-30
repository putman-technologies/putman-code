import { ensureClientSettingsHydrated, persistClientSettingsUpdate } from "./hooks/useSettings";

// Stoke's Slate layout lists threads flat, under Pinned and Chats. Settings save every key, so an
// install from the Ember layout keeps the project tree unless switched once; Labs still turns it on.
const SLATE_LAYOUT_ADOPTED_STORAGE_KEY = "stoke:slate-layout-adopted:v1";

function readAdopted(): boolean {
  try {
    return window.localStorage.getItem(SLATE_LAYOUT_ADOPTED_STORAGE_KEY) !== null;
  } catch {
    // Without storage the switch could not be remembered, and would undo the Labs choice.
    return true;
  }
}

export function startSlateLayoutAdoption(): void {
  if (typeof window === "undefined" || readAdopted()) return;
  void ensureClientSettingsHydrated()
    .then(() =>
      persistClientSettingsUpdate((settings) =>
        settings.boringSidebarEnabled ? { ...settings, boringSidebarEnabled: false } : settings,
      ),
    )
    .then(() => window.localStorage.setItem(SLATE_LAYOUT_ADOPTED_STORAGE_KEY, "1"))
    .catch(() => undefined);
}
