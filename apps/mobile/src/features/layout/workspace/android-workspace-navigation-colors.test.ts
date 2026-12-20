import { describe, expect, it } from "vite-plus/test";

import { MOBILE_THEME_IDS } from "../../../lib/mobileTheme";
import { getMobileThemeRuntimeVariables } from "../../../lib/mobileThemeVariables";
import { androidWorkspaceNavigationColors } from "./android-workspace-navigation-colors";

function luminance(hex: string) {
  const channels = hex
    .slice(1, 7)
    .match(/.{2}/g)!
    .map((channel) => Number.parseInt(channel, 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrast(first: string, second: string) {
  const firstLuminance = luminance(first);
  const secondLuminance = luminance(second);
  return (
    (Math.max(firstLuminance, secondLuminance) + 0.05) /
    (Math.min(firstLuminance, secondLuminance) + 0.05)
  );
}

function expectVisibleSelection(colors: ReturnType<typeof androidWorkspaceNavigationColors>) {
  expect(contrast(colors.indicatorColor, colors.containerColor)).toBeGreaterThanOrEqual(1.5);
  for (const surface of [colors.containerColor, colors.indicatorColor]) {
    expect(contrast(colors.selectedColor, surface)).toBeGreaterThanOrEqual(4.5);
  }
  expect(contrast(colors.unselectedColor, colors.containerColor)).toBeGreaterThanOrEqual(4.5);
}

describe("Android workspace navigation colors", () => {
  it.each(MOBILE_THEME_IDS)("keeps %s selection visible on the tab bar", (themeId) => {
    for (const appearance of ["light", "dark"] as const) {
      const variables = getMobileThemeRuntimeVariables(themeId, appearance, "android");
      const snapshot = { ...variables };
      expectVisibleSelection(androidWorkspaceNavigationColors(variables));
      expect(variables).toEqual(snapshot);
    }
  });

  it("draws the PutmanCode tab bar in the Mac app's sidebar color", () => {
    const variables = getMobileThemeRuntimeVariables("t3-code", "light", "android");
    expect(androidWorkspaceNavigationColors(variables).containerColor).toBe("#efe8dd");
  });
});
