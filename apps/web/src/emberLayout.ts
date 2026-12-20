import { ensureClientSettingsHydrated, persistClientSettingsUpdate } from "./hooks/useSettings";

// PutmanCode's Ember layout lists threads under their projects. Settings save every key, so an
// install from before it keeps the flat list unless switched once; Labs still turns it off.
const EMBER_LAYOUT_ADOPTED_STORAGE_KEY = "putmancode:ember-layout-adopted:v1";

function readAdopted(): boolean {
  try {
    return window.localStorage.getItem(EMBER_LAYOUT_ADOPTED_STORAGE_KEY) !== null;
  } catch {
    // Without storage the switch could not be remembered, and would undo the Labs choice.
    return true;
  }
}

export function startEmberLayoutAdoption(): void {
  if (typeof window === "undefined" || readAdopted()) return;
  void ensureClientSettingsHydrated()
    .then(() =>
      persistClientSettingsUpdate((settings) =>
        settings.boringSidebarEnabled ? settings : { ...settings, boringSidebarEnabled: true },
      ),
    )
    .then(() => window.localStorage.setItem(EMBER_LAYOUT_ADOPTED_STORAGE_KEY, "1"))
    .catch(() => undefined);
}
