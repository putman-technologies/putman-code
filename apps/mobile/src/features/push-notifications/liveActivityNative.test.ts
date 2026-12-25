import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { LIVE_ACTIVITY_ATTRIBUTES_TYPE } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

const mobileRoot = NodePath.resolve(__dirname, "../../..");
const requireFromMobile = NodeModule.createRequire(NodePath.join(mobileRoot, "package.json"));
const widgetsRoot = NodePath.dirname(requireFromMobile.resolve("expo-widgets/package.json"));
const read = (file: string) => NodeFS.readFileSync(NodePath.join(widgetsRoot, file), "utf8");

// Servers push-start cards by naming the Swift attributes type, and the app depends on the
// patched expo-widgets; a version bump that drops either would fail silently on the phone.
describe("expo-widgets native side", () => {
  it("names the attributes type servers push-start", () => {
    expect(read("ios/Widgets/WidgetLiveActivity.swift")).toContain(
      `struct ${LIVE_ACTIVITY_ATTRIBUTES_TYPE}: ActivityAttributes {`,
    );
  });

  it("carries the patch that reads card links and reports pushed cards", () => {
    const event = "onExpoWidgetsLiveActivityStarted";
    expect(read("ios/LiveActivity.swift")).toContain("func getUrl() -> String?");
    expect(read("ios/WidgetsModule.swift")).toContain(`let onLiveActivityStarted = "${event}"`);
    expect(read("ios/WidgetsModule.swift")).toContain('Function("getUrl")');
    expect(read("build/Widgets.js")).toContain(`addListener('${event}', listener)`);
  });
});
