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
// theme, starts in light mode, and draws its default theme in the Mac app's palette with a navy
// tab bar.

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
          label: option.id === DEFAULT_MOBILE_THEME_ID ? "PutmanCode" : option.label,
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

/** PutmanCode's phone palette, matching the Mac app's light workspace and navy navigation. */
const PUTMANCODE_LIGHT_THEME_COLORS: ThemeColors = {
  ...T3_CODE_LIGHT_THEME_COLORS,
  canvas: "#f5f8fc",
  chrome: "#f5f8fc",
  toolbar: "#f5f8fc",
  toolbarForeground: "#17283e",
  toolbarBorder: "#d5dfeb",
  toolbarControl: "#ffffff",
  toolbarControlForeground: "#17283e",
  toolbarControlHover: "#edf2f8",
  surface: "#ffffff",
  surfaceRaised: "#ffffff",
  surfaceOverlay: "#ffffff",
  text: "#17283e",
  textMuted: "#53677f",
  border: "#d5dfeb",
  input: "#c5d3e4",
  focus: "#245db8",
  accent: "#245db8",
  accentForeground: "#ffffff",
  secondary: "#edf2f8",
  secondaryForeground: "#17283e",
  muted: "#edf2f8",
  mutedForeground: "#53677f",
  placeholder: "#6b7f97",
  secondaryLabel: "#53677f",
  iconMuted: "#53677f",
  update: "#245db8",
  updateForeground: "#245db8",
  updateSurface: "#e3ebf7",
  accentSurface: "#e7eef8",
  accentSurfaceForeground: "#17283e",
  messageSurface: "#e7eef8",
  messageForeground: "#17283e",
  messageAction: "#245db8",
  messageActionForeground: "#ffffff",
  messageActionHover: "#1f4f9d",
  codeBackground: "#ffffff",
  codeForeground: "#17283e",
  sidebar: "#edf2f8",
  sidebarForeground: "#17283e",
  sidebarMutedForeground: "#53677f",
  sidebarControlSurface: "#e3eaf3",
  sidebarRowHover: "#e7eef8",
  sidebarRowActive: "#ffffff",
  sidebarRowSelected: "#dde7f4",
  sidebarBorder: "#d5dfeb",
  terminalBackground: "#fbfcfe",
  terminalForeground: "#17283e",
  terminalCursor: "#245db8",
  terminalSelection: "#cddbee",
  terminalScrollbar: "#ccd7e4",
  terminalScrollbarHover: "#b4c4d6",
};

const PUTMANCODE_DARK_THEME_COLORS: ThemeColors = {
  ...T3_CODE_DARK_THEME_COLORS,
  canvas: "#0c1626",
  chrome: "#0c1626",
  toolbar: "#0c1626",
  toolbarForeground: "#e8eef7",
  toolbarBorder: "#1f3350",
  toolbarControl: "#13223a",
  toolbarControlForeground: "#e8eef7",
  toolbarControlHover: "#172a45",
  surface: "#111f35",
  surfaceRaised: "#13233b",
  surfaceOverlay: "#13233b",
  text: "#e8eef7",
  textMuted: "#93a7c0",
  border: "#1f3350",
  input: "#2a4262",
  focus: "#5b93f0",
  accent: "#4f8cf2",
  accentForeground: "#ffffff",
  secondary: "#13223a",
  secondaryForeground: "#e8eef7",
  muted: "#111f35",
  mutedForeground: "#93a7c0",
  placeholder: "#7f94ae",
  secondaryLabel: "#93a7c0",
  iconMuted: "#93a7c0",
  errorSurface: "#33151c",
  warningSurface: "#2f2410",
  update: "#4f8cf2",
  updateForeground: "#7fb0ff",
  updateSurface: "#14274a",
  accentSurface: "#172a45",
  accentSurfaceForeground: "#e8eef7",
  messageSurface: "#1a3050",
  messageForeground: "#e8eef7",
  messageAction: "#3570d8",
  messageActionForeground: "#ffffff",
  messageActionHover: "#2f68cc",
  codeBackground: "#0f1c30",
  codeForeground: "#e8eef7",
  sidebar: "#0a1322",
  sidebarForeground: "#e8eef7",
  sidebarMutedForeground: "#93a7c0",
  sidebarControlSurface: "#13223a",
  sidebarRowHover: "#13223a",
  sidebarRowActive: "#1a2f4d",
  sidebarRowSelected: "#172a45",
  sidebarBorder: "#1a2b45",
  terminalBackground: "#0c1626",
  terminalForeground: "#e8eef7",
  terminalCursor: "#8fb6ff",
  terminalSelection: "#27406a",
  terminalScrollbar: "#22385a",
  terminalScrollbarHover: "#2f4a72",
};

/** The navy bar the Mac app uses for navigation, here behind the phone's tabs. */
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
  light: { bar: "#172d49", foreground: "#ffffff", muted: "#b7cbe2", indicator: "#2d5079" },
  dark: { bar: "#102038", foreground: "#ffffff", muted: "#93a7c0", indicator: "#1f3a60" },
};

export function createMobileThemeVariables(
  colors: ThemeColors,
  appearance: MobileThemeAppearance,
  groupedCardColor?: string,
  prominentAction?: readonly [string, string],
) {
  const c = nativeColors(colors);
  return {
    ...createSharedMobileThemeVariables(colors, appearance, groupedCardColor, prominentAction),
    // Other themes draw their tab bar like their sidebar; PutmanCode replaces these with navy.
    "--color-nav-bar": c.sidebar,
    "--color-nav-bar-foreground": c.sidebarForeground,
    "--color-nav-bar-muted": c.sidebarMutedForeground,
    "--color-nav-bar-indicator": c.sidebarRowActive,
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
