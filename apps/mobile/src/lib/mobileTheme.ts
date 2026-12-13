// The theme derivation is shared with apps/mobile-nitro.
import {
  DEFAULT_MOBILE_THEME_ID,
  MOBILE_THEME_OPTIONS as SHARED_MOBILE_THEME_OPTIONS,
  type MobileThemeMode,
} from "@t3tools/shared/mobileTheme";

export * from "@t3tools/shared/mobileTheme";

// PutmanCode: these local exports shadow the shared ones so the phone app shows its own name for
// the default theme and starts in light mode.
export const MOBILE_THEME_OPTIONS: typeof SHARED_MOBILE_THEME_OPTIONS =
  SHARED_MOBILE_THEME_OPTIONS.map((option) =>
    option.id === DEFAULT_MOBILE_THEME_ID ? { ...option, label: "PutmanCode" } : option,
  );

export function normalizeMobileThemeMode(value: unknown): MobileThemeMode {
  return value === "light" || value === "dark" || value === "system" ? value : "light";
}
