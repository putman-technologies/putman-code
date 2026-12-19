import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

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
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  // Only the release key has a published fingerprint; Dev and Preview builds use debug keys.
  if (identifier === "com.putmantechnologies.putmancode") {
    expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
  }
});

it("signs iOS builds with the Putman Technologies team", async () => {
  const config = await loadConfig("production");
  expect(config.ios?.appleTeamId).toBe("2NZKUVA6F5");
});

it("opens putmancode:// links and still accepts the old t3code:// links", async () => {
  expect((await loadConfig("production")).scheme).toEqual(["putmancode", "t3code"]);
  expect((await loadConfig("preview")).scheme).toEqual(["putmancode-preview", "t3code-preview"]);
  expect((await loadConfig("development")).scheme).toEqual(["putmancode-dev", "t3code-dev"]);
});

it("builds no home-screen widgets, share extension or app shortcuts", async () => {
  const config = await loadConfig("production");
  const plugins = config.plugins?.map((entry) => (Array.isArray(entry) ? entry[0] : entry));
  expect(plugins).not.toContain("expo-widgets");
  expect(plugins).not.toContain("expo-sharing");
  expect(plugins).not.toContain("expo-quick-actions");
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

it("brands Android notifications without adding the iOS push entitlement", async () => {
  const config = await loadConfig("production");
  const plugin = config.plugins?.find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-notifications",
  );
  expect(plugin).toEqual([
    "expo-notifications",
    {
      icon: "./assets/putman/android-notification-icon.png",
      color: "#245db8",
      defaultChannel: "agent-alerts",
      enableRemoteNotifications: false,
    },
  ]);
  expect(config.ios?.entitlements?.["aps-environment"]).toBeUndefined();
});
