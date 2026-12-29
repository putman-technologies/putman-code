import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

const temporaryHomes: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of temporaryHomes.splice(0))
    NodeFS.rmSync(home, { recursive: true, force: true });
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.putmantechnologies.putmancode"],
  ["development", "com.putmantechnologies.putmancode.dev"],
  ["preview", "com.putmantechnologies.putmancode.preview"],
  ["production", "com.putmantechnologies.putmancode"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
});

it.each(["development", "preview", "production"])(
  "claims none of upstream T3's domains for APP_VARIANT=%j",
  async (value) => {
    const config = await loadConfig(value);
    // clerk.t3.codes and app.t3.codes list upstream's Apple team and keys, never PutmanCode's.
    expect(config.ios?.associatedDomains ?? []).toEqual([]);
    expect(config.android?.intentFilters ?? []).toEqual([]);
    expect(JSON.stringify(config)).not.toContain("t3.codes");
  },
);

it("signs iOS builds with the Putman Technologies team", async () => {
  const config = await loadConfig("production");
  expect(config.ios?.appleTeamId).toBe("2NZKUVA6F5");
});

it.each([
  ["development", "PutmanCode Dev", "Stoke Dev"],
  ["preview", "PutmanCode Preview", "Stoke Preview"],
  ["production", "PutmanCode", "Stoke"],
])(
  "shows Stoke for APP_VARIANT=%j but keeps the native project name",
  async (value, projectName, label) => {
    const config = await loadConfig(value);
    // The iOS build recipe opens the workspace and scheme that `name` creates.
    expect(config.name).toBe(projectName);
    expect(config.ios?.infoPlist?.CFBundleDisplayName).toBe(label);
    expect(config.ios?.infoPlist?.CFBundleName).toBe(label);
    expect(config.plugins).toContainEqual(["./plugins/withAndroidAppLabel.cjs", { label }]);
  },
);

it("opens putmancode:// links and still accepts the old t3code:// links", async () => {
  expect((await loadConfig("production")).scheme).toEqual(["putmancode", "t3code"]);
  expect((await loadConfig("preview")).scheme).toEqual(["putmancode-preview", "t3code-preview"]);
  expect((await loadConfig("development")).scheme).toEqual(["putmancode-dev", "t3code-dev"]);
});

it("leaves Live Activities, home-screen widgets, the share extension and app shortcuts out", async () => {
  const config = await loadConfig("production");
  const plugins = config.plugins?.map((entry) => (Array.isArray(entry) ? entry[0] : entry));
  expect(plugins).not.toContain("expo-sharing");
  expect(plugins).not.toContain("expo-quick-actions");
  expect(plugins).not.toContain("expo-widgets");
  expect(plugins).not.toContain("./plugins/withWidgetLogoAsset.cjs");
  expect(config.extra?.liveActivities).toBe(false);
});

it("builds the Live Activity extension back in with T3CODE_IOS_LIVE_ACTIVITIES=1", async () => {
  vi.stubEnv("T3CODE_IOS_LIVE_ACTIVITIES", "1");
  const config = await loadConfig("production");
  expect(config.extra?.liveActivities).toBe(true);
  const widgets = config.plugins?.find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-widgets",
  );
  expect(widgets).toEqual([
    "expo-widgets",
    {
      bundleIdentifier: "com.putmantechnologies.putmancode.widgets",
      groupIdentifier: "group.com.putmantechnologies.putmancode",
      enablePushNotifications: true,
      frequentUpdates: true,
      deploymentTarget: "18.0",
      enableAndroid: false,
      widgets: [],
    },
  ]);
});

it("leaves over-the-air updates off without a PutmanCode update server", async () => {
  const config = await loadConfig("production");
  expect(config.updates?.enabled).toBe(false);
  expect(config.updates?.url).toBeUndefined();
});

function emptyHome() {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "putmancode-home-"));
  temporaryHomes.push(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("T3CODE_ANDROID_GOOGLE_SERVICES_FILE", "");
  vi.stubEnv("PUTMANCODE_GOOGLE_SERVICES_FILE", "");
  return home;
}

function writeGoogleServices(path: string) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, "{}");
  return path;
}

it("builds without Firebase when no google-services.json exists", async () => {
  emptyHome();
  vi.stubEnv("PUTMANCODE_GOOGLE_SERVICES_FILE", "/nonexistent/google-services.json");
  const config = await loadConfig("production");
  expect(config.android?.googleServicesFile).toBeUndefined();
});

it("uses the google-services.json PUTMANCODE_GOOGLE_SERVICES_FILE names", async () => {
  const home = emptyHome();
  writeGoogleServices(NodePath.join(home, ".config", "putmancode", "google-services.json"));
  const named = writeGoogleServices(NodePath.join(home, "firebase", "google-services.json"));
  vi.stubEnv("PUTMANCODE_GOOGLE_SERVICES_FILE", named);
  const config = await loadConfig("production");
  expect(config.android?.googleServicesFile).toBe(named);
});

it("falls back to the build machine's google-services.json", async () => {
  const home = emptyHome();
  const local = writeGoogleServices(
    NodePath.join(home, ".config", "putmancode", "google-services.json"),
  );
  const config = await loadConfig("production");
  expect(config.android?.googleServicesFile).toBe(local);
});

it("brands Android notifications and turns on iPhone push", async () => {
  const config = await loadConfig("production");
  const plugin = config.plugins?.find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-notifications",
  );
  expect(plugin).toEqual([
    "expo-notifications",
    {
      icon: "./assets/putman/android-notification-icon.png",
      color: "#ff5b23",
      defaultChannel: "agent-alerts",
      enableRemoteNotifications: true,
    },
  ]);
});
