import { describe, expect, it } from "vite-plus/test";
import {
  ownsPhoneSetting,
  phoneSettingsPatch,
  phoneThemePatch,
  readPhoneSettings,
} from "./phoneSync";

const locales = ["en", "de", "ja"];

describe("phone settings sync", () => {
  it("reads unset preferences as the app's defaults so they never look deleted", () => {
    expect(Object.fromEntries(readPhoneSettings({}))).toEqual({
      language: '"en"',
      toolCallVisibility: '"showAll"',
      mathRenderingEnabled: "false",
      sidebarWorkingShelfEnabled: "true",
    });
  });

  it("applies desktop values it understands and skips the rest", () => {
    const patch = phoneSettingsPatch(
      [
        { id: "language", value: '"de"' },
        { id: "toolCallVisibility", value: '"zen"' },
        { id: "sidebarWorkingShelfEnabled", value: "false" },
        { id: "mathRenderingEnabled", value: '"yes"' },
        { id: "diffLayout", value: '"split"' },
      ],
      locales,
    );
    expect(patch).toEqual({
      language: "de",
      toolCallVisibility: "zen",
      workingShelfEnabled: false,
    });
    expect(phoneSettingsPatch([{ id: "language", value: '"tlh"' }], locales)).toEqual({});
  });

  it("owns only the settings it shares", () => {
    expect(ownsPhoneSetting("language")).toBe(true);
    expect(ownsPhoneSetting("diffLayout")).toBe(false);
  });

  it("follows desktop themes the phone has and ignores custom ones", () => {
    expect(phoneThemePatch([{ id: "theme", value: '"grove"' }])).toEqual({
      themeId: "grove",
      lightThemeId: "grove",
      darkThemeId: "grove",
    });
    expect(phoneThemePatch([{ id: "theme", value: '"system"' }])).toMatchObject({
      themeId: "t3-code",
    });
    expect(phoneThemePatch([{ id: "theme", value: '"my-custom"' }])).toEqual({});
    expect(phoneThemePatch([{ id: "appearance", value: '"dark"' }])).toEqual({ themeMode: "dark" });
  });
});
