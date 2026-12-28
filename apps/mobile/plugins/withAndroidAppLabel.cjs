const { AndroidConfig, withAndroidManifest, withStringsXml } = require("expo/config-plugins");

// Expo labels the app with app_name, which it writes from `name`. That name also names the native
// projects, so the launcher and Settings label come from a resource of their own instead.
const LABEL_RESOURCE = "app_label";

module.exports = function withAndroidAppLabel(config, { label }) {
  if (typeof label !== "string" || label.trim() === "") {
    throw new Error("withAndroidAppLabel: pass a label.");
  }
  config = withStringsXml(config, (nextConfig) => {
    nextConfig.modResults = AndroidConfig.Strings.setStringItem(
      [
        AndroidConfig.Resources.buildResourceItem({
          name: LABEL_RESOURCE,
          value: label,
          translatable: false,
        }),
      ],
      nextConfig.modResults,
    );
    return nextConfig;
  });
  return withAndroidManifest(config, (nextConfig) => {
    const manifest = nextConfig.modResults;
    AndroidConfig.Manifest.getMainApplicationOrThrow(manifest).$["android:label"] =
      `@string/${LABEL_RESOURCE}`;
    AndroidConfig.Manifest.getMainActivityOrThrow(manifest).$["android:label"] =
      `@string/${LABEL_RESOURCE}`;
    return nextConfig;
  });
};
