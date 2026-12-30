// The theme derivation is shared with apps/mobile-nitro.
import {
  MOBILE_THEME_IDS as PALETTE_THEME_IDS,
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
  type ThemeColors,
} from "@t3tools/shared/themePalettes";
import type { ThemePreviewColors } from "@t3tools/shared/themePreview";
import {
  DEFAULT_MOBILE_THEME_ID,
  MOBILE_THEME_OPTIONS as SHARED_MOBILE_THEME_OPTIONS,
  createMobileThemeVariables as createSharedMobileThemeVariables,
  getMobileThemeColors as getSharedMobileThemeColors,
  nativeColors,
  themeColorToNativeColor,
  type MobileThemeAppearance,
  type MobileThemeMode,
} from "@t3tools/shared/mobileTheme";

export * from "@t3tools/shared/mobileTheme";

// PutmanCode: the local exports below shadow the shared ones. The phone app has no Material You
// theme, starts in light mode, and draws its default theme in the desktop app's Paper and Slate
// palettes.

export const MOBILE_THEME_IDS = PALETTE_THEME_IDS;
export type MobileThemeId = (typeof MOBILE_THEME_IDS)[number];
export type MobileThemeIds = Readonly<Record<MobileThemeAppearance, MobileThemeId>>;

export const MOBILE_THEME_OPTIONS: ReadonlyArray<{
  readonly id: MobileThemeId;
  readonly label: string;
}> = SHARED_MOBILE_THEME_OPTIONS.flatMap((option) =>
  isMobileThemeId(option.id)
    ? [
        {
          id: option.id,
          label: option.id === DEFAULT_MOBILE_THEME_ID ? "Stoke" : option.label,
        },
      ]
    : [],
);

export function createMobileThemeSelectionPatch(
  themeIds: MobileThemeIds,
  activeAppearance: MobileThemeAppearance,
  selectedAppearance: MobileThemeAppearance,
  value: MobileThemeId,
) {
  const nextThemeIds: MobileThemeIds = {
    light: selectedAppearance === "light" ? value : themeIds.light,
    dark: selectedAppearance === "dark" ? value : themeIds.dark,
  };
  return {
    lightThemeId: nextThemeIds.light,
    darkThemeId: nextThemeIds.dark,
    themeId: nextThemeIds[activeAppearance],
  };
}

export function createMobileThemePairPatch(value: MobileThemeId) {
  return { lightThemeId: value, darkThemeId: value, themeId: value };
}

function isMobileThemeId(value: unknown): value is MobileThemeId {
  return typeof value === "string" && (MOBILE_THEME_IDS as readonly string[]).includes(value);
}

function normalizeMobileThemeId(value: unknown): MobileThemeId {
  return isMobileThemeId(value) ? value : DEFAULT_MOBILE_THEME_ID;
}

export function normalizeMobileThemeMode(value: unknown): MobileThemeMode {
  return value === "light" || value === "dark" || value === "system" ? value : "light";
}

/** A saved Material You choice, which the phone app no longer offers, falls back to PutmanCode. */
export function resolveMobileThemeIds(preferences: {
  readonly themeId?: unknown;
  readonly lightThemeId?: unknown;
  readonly darkThemeId?: unknown;
}): MobileThemeIds {
  const legacyThemeId = normalizeMobileThemeId(preferences.themeId);
  return {
    light:
      preferences.lightThemeId === undefined
        ? legacyThemeId
        : normalizeMobileThemeId(preferences.lightThemeId),
    dark:
      preferences.darkThemeId === undefined
        ? legacyThemeId
        : normalizeMobileThemeId(preferences.darkThemeId),
  };
}

/** The phone palette: Paper in light mode, Slate in dark, matching the desktop app. */
const PUTMANCODE_LIGHT_THEME_COLORS: ThemeColors = {
  ...T3_CODE_LIGHT_THEME_COLORS,
  canvas: "#f6f1e9",
  chrome: "#f6f1e9",
  toolbar: "#f6f1e9",
  toolbarForeground: "#1d1a16",
  toolbarBorder: "#e3dbcf",
  toolbarControl: "#fdfaf5",
  toolbarControlForeground: "#1d1a16",
  toolbarControlHover: "#efe8dd",
  surface: "#fdfaf5",
  surfaceRaised: "#fdfaf5",
  surfaceOverlay: "#fdfaf5",
  text: "#1d1a16",
  textMuted: "#6f675d",
  border: "#e3dbcf",
  input: "#d6ccbe",
  focus: "#d23d0c",
  accent: "#d23d0c",
  accentForeground: "#ffffff",
  secondary: "#efe8dd",
  secondaryForeground: "#1d1a16",
  muted: "#efe8dd",
  mutedForeground: "#6f675d",
  placeholder: "#8a8177",
  secondaryLabel: "#6f675d",
  iconMuted: "#6f675d",
  update: "#d23d0c",
  updateForeground: "#b8380d",
  updateSurface: "#f7e2d6",
  accentSurface: "#ebe3d7",
  accentSurfaceForeground: "#1d1a16",
  messageSurface: "#ebe4d8",
  messageForeground: "#1d1a16",
  messageAction: "#d23d0c",
  messageActionForeground: "#ffffff",
  messageActionHover: "#c23a0d",
  codeBackground: "#fdfaf5",
  codeForeground: "#1d1a16",
  sidebar: "#efe8dd",
  sidebarForeground: "#1d1a16",
  sidebarMutedForeground: "#6f675d",
  sidebarControlSurface: "#e6ded2",
  sidebarRowHover: "#e9e1d5",
  sidebarRowActive: "#fdfaf5",
  sidebarRowSelected: "#f8f3ec",
  sidebarBorder: "#e1d8cb",
  terminalBackground: "#faf6f0",
  terminalForeground: "#1d1a16",
  terminalCursor: "#b8380d",
  terminalSelection: "#f0d5c4",
  terminalScrollbar: "#ddd3c5",
  terminalScrollbarHover: "#c9bdad",
};

const PUTMANCODE_DARK_THEME_COLORS: ThemeColors = {
  ...T3_CODE_DARK_THEME_COLORS,
  canvas: "#121826",
  chrome: "#121826",
  toolbar: "#121826",
  toolbarForeground: "#e7eaf0",
  toolbarBorder: "#2a3242",
  toolbarControl: "#1b2230",
  toolbarControlForeground: "#e7eaf0",
  toolbarControlHover: "#212937",
  surface: "#1b2230",
  surfaceRaised: "#212937",
  surfaceOverlay: "#232b3a",
  text: "#e7eaf0",
  textMuted: "#8d95a5",
  border: "#2a3242",
  input: "#363f51",
  focus: "#ff6a2b",
  accent: "#ff6a2b",
  accentForeground: "#1a0a02",
  secondary: "#212937",
  secondaryForeground: "#e7eaf0",
  muted: "#1b2230",
  mutedForeground: "#8d95a5",
  placeholder: "#7a8292",
  secondaryLabel: "#8d95a5",
  iconMuted: "#8d95a5",
  errorSurface: "#331e2a",
  warningSurface: "#2f2719",
  update: "#ff6a2b",
  updateForeground: "#ff9b6e",
  updateSurface: "#332327",
  accentSurface: "#212937",
  accentSurfaceForeground: "#e7eaf0",
  messageSurface: "#1f2735",
  messageForeground: "#e7eaf0",
  messageAction: "#ff6a2b",
  messageActionForeground: "#1a0a02",
  messageActionHover: "#ff7d45",
  codeBackground: "#1b2230",
  codeForeground: "#e7eaf0",
  sidebar: "#222a38",
  sidebarForeground: "#e7eaf0",
  sidebarMutedForeground: "#8d95a5",
  sidebarControlSurface: "#2a3343",
  sidebarRowHover: "#2b3444",
  sidebarRowActive: "#353e4f",
  sidebarRowSelected: "#313a4a",
  sidebarBorder: "#2c3444",
  terminalBackground: "#121826",
  terminalForeground: "#e7eaf0",
  terminalCursor: "#ff9b6e",
  terminalSelection: "#4b2f2e",
  terminalScrollbar: "#2a3242",
  terminalScrollbarHover: "#363f51",
};

/**
 * The phone's tab bar, drawn like the desktop app's sidebar. The selected tab is ember, as iOS tints it
 * with the accent; Android darkens it where its indicator needs the contrast.
 */
const PUTMANCODE_NAV_BAR: Readonly<
  Record<
    ThemeAppearance,
    {
      readonly bar: string;
      readonly foreground: string;
      readonly muted: string;
      readonly indicator: string;
    }
  >
> = {
  light: { bar: "#efe8dd", foreground: "#d23d0c", muted: "#6f675d", indicator: "#e3d9cb" },
  dark: { bar: "#222a38", foreground: "#ff6a2b", muted: "#8d95a5", indicator: "#353e4f" },
};

/** The empty draft's halftone tint, as on the desktop: a texture in Paper, a glow in Slate. */
const PUTMANCODE_DRAFT_HALFTONE: Readonly<
  Record<MobileThemeAppearance, { readonly color: string; readonly opacity: number }>
> = {
  light: { color: "#e4552a", opacity: 0.5 },
  dark: { color: "#c4401b", opacity: 0.55 },
};

/** Only the PutmanCode theme draws the halftone; other themes keep a plain draft screen. */
export function getMobileDraftHalftone(themeId: MobileThemeId, appearance: MobileThemeAppearance) {
  return themeId === DEFAULT_MOBILE_THEME_ID ? PUTMANCODE_DRAFT_HALFTONE[appearance] : null;
}

export function createMobileThemeVariables(
  colors: ThemeColors,
  appearance: MobileThemeAppearance,
  groupedCardColor?: string,
  prominentAction?: readonly [string, string],
) {
  const c = nativeColors(colors);
  return {
    ...createSharedMobileThemeVariables(colors, appearance, groupedCardColor, prominentAction),
    // Other themes draw their tab bar like their sidebar; PutmanCode sets its own below.
    "--color-nav-bar": c.sidebar,
    "--color-nav-bar-foreground": c.sidebarForeground,
    "--color-nav-bar-muted": c.sidebarMutedForeground,
    "--color-nav-bar-indicator": c.sidebarRowActive,
    // Live work ("Setting up", "Working") stays upstream's sky blue in other themes; PutmanCode
    // turns it ember below. Tailwind's sky-600 and sky-400.
    "--color-status-working": appearance === "dark" ? "#00bcff" : "#0084d1",
  };
}

export type MobileThemeVariable = keyof ReturnType<typeof createMobileThemeVariables>;
export type MobileThemeVariables = Readonly<Record<MobileThemeVariable, string>>;

export function getMobileThemeColors(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
): ThemeColors {
  if (themeId === DEFAULT_MOBILE_THEME_ID) {
    return appearance === "dark" ? PUTMANCODE_DARK_THEME_COLORS : PUTMANCODE_LIGHT_THEME_COLORS;
  }
  return getSharedMobileThemeColors(themeId, appearance);
}

export function getMobileThemeVariables(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  overrides: Partial<MobileThemeVariables> | null = null,
): MobileThemeVariables {
  const colors = getMobileThemeColors(themeId, appearance);
  const groupedCard =
    themeId === DEFAULT_MOBILE_THEME_ID
      ? colors.surface
      : themeId === "t3-chat"
        ? appearance === "light"
          ? colors.toolbarControl
          : colors.surface
        : colors.muted;
  const baseVariables = createMobileThemeVariables(
    colors,
    appearance,
    groupedCard,
    themeId === "t3-chat" && appearance === "dark"
      ? [colors.messageActionForeground, colors.messageAction]
      : themeId !== DEFAULT_MOBILE_THEME_ID && themeId !== "t3-chat"
        ? [colors.messageAction, colors.messageActionForeground]
        : undefined,
  );

  const navBar = PUTMANCODE_NAV_BAR[appearance];
  const themed =
    themeId === DEFAULT_MOBILE_THEME_ID
      ? {
          ...baseVariables,
          "--color-nav-bar": navBar.bar,
          "--color-nav-bar-foreground": navBar.foreground,
          "--color-nav-bar-muted": navBar.muted,
          "--color-nav-bar-indicator": navBar.indicator,
          "--color-status-working": baseVariables["--color-primary-text"],
        }
      : baseVariables;

  return overrides ? ({ ...themed, ...overrides } as MobileThemeVariables) : themed;
}

export function getMobileThemePreviewColors(
  themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
): ThemePreviewColors {
  const colors = getMobileThemeColors(themeId, appearance);
  return {
    canvas: themeColorToNativeColor(colors.canvas),
    accent: themeColorToNativeColor(colors.accent),
    messageAction: themeColorToNativeColor(colors.messageAction),
  };
}
