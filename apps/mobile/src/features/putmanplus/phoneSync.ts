import { ToolCallVisibility } from "@t3tools/contracts/settings";
import { BUILT_IN_THEME_IDS, MOBILE_DEFAULT_THEME_ID } from "@t3tools/shared/themePalettes";
import * as Schema from "effect/Schema";
import type { Preferences } from "../../persistence/mobile-preferences";

type Change = { readonly id: string; readonly value: string | null };
const isToolCallVisibility = Schema.is(ToolCallVisibility);

/**
 * The phone's preferences that mean the same thing as a desktop and web setting, by synced id.
 * Each reads with the same default the app uses, so an unset preference never looks deleted.
 */
const SHARED_SETTINGS = {
  language: {
    read: (preferences: Preferences) => preferences.language ?? "en",
    patch: (value: unknown, locales: ReadonlyArray<string>): Partial<Preferences> | null =>
      typeof value === "string" && locales.includes(value) ? { language: value } : null,
  },
  toolCallVisibility: {
    read: (preferences: Preferences) => preferences.toolCallVisibility ?? "showAll",
    patch: (value: unknown): Partial<Preferences> | null =>
      isToolCallVisibility(value) ? { toolCallVisibility: value } : null,
  },
  mathRenderingEnabled: {
    read: (preferences: Preferences) => preferences.mathRenderingEnabled === true,
    patch: (value: unknown): Partial<Preferences> | null =>
      typeof value === "boolean" ? { mathRenderingEnabled: value } : null,
  },
  sidebarWorkingShelfEnabled: {
    read: (preferences: Preferences) => preferences.workingShelfEnabled !== false,
    patch: (value: unknown): Partial<Preferences> | null =>
      typeof value === "boolean" ? { workingShelfEnabled: value } : null,
  },
} as const;

type SharedSetting = keyof typeof SHARED_SETTINGS;
const isSharedSetting = (id: string): id is SharedSetting => Object.hasOwn(SHARED_SETTINGS, id);

export const ownsPhoneSetting = isSharedSetting;

export function readPhoneSettings(preferences: Preferences): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(SHARED_SETTINGS).map(([id, setting]) => [
      id,
      JSON.stringify(setting.read(preferences)),
    ]),
  );
}

export function phoneSettingsPatch(
  changes: ReadonlyArray<Change>,
  locales: ReadonlyArray<string>,
): Partial<Preferences> {
  const patch: Partial<Preferences> = {};
  for (const { id, value } of changes) {
    if (value === null || !isSharedSetting(id)) continue;
    const next = SHARED_SETTINGS[id].patch(JSON.parse(value), locales);
    if (next) Object.assign(patch, next);
  }
  return patch;
}

// The phone shares light, dark or system with desktop and web; its own theme list differs.
export const ownsPhoneTheme = (id: string) => id === "appearance";

export const readPhoneTheme = (preferences: Preferences): ReadonlyMap<string, string> =>
  new Map([["appearance", JSON.stringify(preferences.themeMode ?? "light")]]);

/**
 * Follows the desktop theme when the phone has the same one. Desktop's plain light, dark and
 * system themes are the phone's default theme; desktop-only custom themes leave the phone alone.
 */
export function phoneThemePatch(changes: ReadonlyArray<Change>): Partial<Preferences> {
  const patch: Partial<Preferences> = {};
  for (const { id, value } of changes) {
    if (value === null) continue;
    const parsed: unknown = JSON.parse(value);
    if (id === "appearance" && (parsed === "light" || parsed === "dark" || parsed === "system"))
      Object.assign(patch, { themeMode: parsed });
    if (id !== "theme" || typeof parsed !== "string") continue;
    const themeId =
      parsed === "light" || parsed === "dark" || parsed === "system"
        ? MOBILE_DEFAULT_THEME_ID
        : BUILT_IN_THEME_IDS.find((builtIn) => builtIn === parsed);
    if (themeId) Object.assign(patch, { themeId, lightThemeId: themeId, darkThemeId: themeId });
  }
  return patch;
}
