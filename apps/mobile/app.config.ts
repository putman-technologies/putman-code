// oxlint-disable effecttsgo/node-builtin-import -- Expo evaluates this config in Node before any Effect runtime exists.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { ExpoConfig } from "expo/config";

import { loadRepoEnv } from "../../scripts/lib/public-config.ts";

type AppVariant = "development" | "preview" | "production";

const repoEnv = loadRepoEnv();
Object.assign(process.env, repoEnv);
// Expo's TypeScript setup otherwise installs `typescript` on every start; we typecheck with tsrs.
process.env.EXPO_NO_TYPESCRIPT_SETUP = "1";

const APP_VARIANT = resolveAppVariant(repoEnv.APP_VARIANT);
const isIosPersonalTeamBuild = repoEnv.T3CODE_IOS_PERSONAL_TEAM === "1";
// iPhone Live Activities are off since Stoke 2.0 Beta 5: no widget extension, so the app starts no
// cards and tells servers it has none. T3CODE_IOS_LIVE_ACTIVITIES=1 builds them back in. Personal
// Teams cannot sign the extension either way.
const iosLiveActivities = !isIosPersonalTeamBuild && process.env.T3CODE_IOS_LIVE_ACTIVITIES === "1";
const runtimeVersionPolicy =
  process.env.MOBILE_VERSION_POLICY ??
  (APP_VARIANT === "development" ? "appVersion" : "fingerprint");

const personalTeamBundleIdentifier = repoEnv.T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID?.trim();
const IOS_BUNDLE_IDENTIFIER_PATTERN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

// An unconfigured native Observe client otherwise falls back to Expo's ingest.
const diagnosticsUrl = repoEnv.PUTMANCODE_MOBILE_CRASH_REPORT_URL?.trim() || null;
const mobileUpdatesUrl = repoEnv.PUTMANCODE_MOBILE_UPDATES_URL?.trim() || null;
const PUTMANCODE_APPLE_TEAM_ID = "2NZKUVA6F5";
// One build number per release, shared by the iOS bundle version and Android versionCode.
const mobileBuildNumber = parseMobileBuildNumber(repoEnv.PUTMANCODE_MOBILE_BUILD_NUMBER);
const observeEndpointUrl = diagnosticsUrl ?? "https://observe.invalid";

if (
  isIosPersonalTeamBuild &&
  (!personalTeamBundleIdentifier ||
    !IOS_BUNDLE_IDENTIFIER_PATTERN.test(personalTeamBundleIdentifier))
) {
  throw new Error(
    "T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID must be a reverse-DNS identifier such as com.example.t3code when T3CODE_IOS_PERSONAL_TEAM=1.",
  );
}

// Every variant uses the Stoke icon; the app name tells Dev and Preview apart.
const PUTMANCODE_ASSETS = {
  appIcon: "./assets/putman/putmancode-ios-1024.png",
  iosIcon: "./assets/putman/putmancode-ios-1024.png",
  androidAdaptiveForeground: "./assets/putman/android-icon-foreground.png",
  androidAdaptiveBackgroundColor: "#060606",
  androidAdaptiveBackgroundImage: "./assets/putman/android-icon-background.png",
  androidMonochromeIcon: "./assets/putman/android-icon-monochrome.png",
  androidNotificationIcon: "./assets/putman/android-notification-icon.png",
  androidNotificationColor: "#ff5b23",
} as const;

const DEVELOPMENT_ASSETS = PUTMANCODE_ASSETS;
const PREVIEW_ASSETS = PUTMANCODE_ASSETS;
const RELEASE_ASSETS = PUTMANCODE_ASSETS;

// `appName` names the native projects and build products that the iOS build recipe uses, so it
// keeps 1.x's name; `displayName` is what the home screen, launcher and Settings show.
const VARIANT_CONFIG = {
  development: {
    appName: "PutmanCode Dev",
    displayName: "Stoke Dev",
    scheme: "putmancode-dev",
    legacyScheme: "t3code-dev",
    iosBundleIdentifier: "com.putmantechnologies.putmancode.dev",
    androidPackage: "com.putmantechnologies.putmancode.dev",
    assets: DEVELOPMENT_ASSETS,
  },
  preview: {
    appName: "PutmanCode Preview",
    displayName: "Stoke Preview",
    scheme: "putmancode-preview",
    legacyScheme: "t3code-preview",
    iosBundleIdentifier: "com.putmantechnologies.putmancode.preview",
    androidPackage: "com.putmantechnologies.putmancode.preview",
    assets: PREVIEW_ASSETS,
  },
  production: {
    appName: "PutmanCode",
    displayName: "Stoke",
    scheme: "putmancode",
    legacyScheme: "t3code",
    iosBundleIdentifier: "com.putmantechnologies.putmancode",
    androidPackage: "com.putmantechnologies.putmancode",
    assets: RELEASE_ASSETS,
  },
} as const;

function parseMobileBuildNumber(value: string | undefined): number | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (!/^[1-9][0-9]{0,8}$/.test(trimmed)) {
    throw new Error("PUTMANCODE_MOBILE_BUILD_NUMBER must be a positive whole number.");
  }
  return Number(trimmed);
}

function resolveAppVariant(value: string | undefined): AppVariant {
  switch (value) {
    case "development":
    case "preview":
    case "production":
      return value;
    case undefined:
      return "production";
    default:
      throw new Error("APP_VARIANT must be development, preview, or production.");
  }
}

/**
 * Firebase's Android config, which phone notifications need. It holds the project's keys, so it is
 * never committed: a set path, then the build machine's copy, else none and the app builds without
 * notifications.
 */
function resolveGoogleServicesFile(): string | undefined {
  const candidates = [
    process.env.PUTMANCODE_GOOGLE_SERVICES_FILE?.trim(),
    // CI writes the EAS file secret here.
    process.env.T3CODE_ANDROID_GOOGLE_SERVICES_FILE?.trim(),
    NodePath.join(NodeOS.homedir(), ".config", "putmancode", "google-services.json"),
  ];
  return candidates.find((path) => path !== undefined && path !== "" && NodeFS.existsSync(path));
}

const googleServicesFile = resolveGoogleServicesFile();

const variant = VARIANT_CONFIG[APP_VARIANT];
// No associated domains or https app links: upstream T3's clerk.t3.codes and app.t3.codes serve
// association files for upstream's Apple team and keys, never PutmanCode's, so they can't verify.
const iosBundleIdentifier = isIosPersonalTeamBuild
  ? personalTeamBundleIdentifier!
  : variant.iosBundleIdentifier;

const dmSansFonts = {
  regular: "@expo-google-fonts/dm-sans/400Regular/DMSans_400Regular.ttf",
  medium: "@expo-google-fonts/dm-sans/500Medium/DMSans_500Medium.ttf",
  bold: "@expo-google-fonts/dm-sans/700Bold/DMSans_700Bold.ttf",
} as const;

const mesloFonts = {
  regular: "./assets/fonts/MesloLGS-NF-Regular.ttf",
  bold: "./assets/fonts/MesloLGS-NF-Bold.ttf",
} as const;

// PutmanCode: the display serif (MOBILE_DISPLAY_FONT in src/lib/fontFamilies.ts), two weights only.
const newsreaderFonts = {
  regular: "@expo-google-fonts/newsreader/400Regular/Newsreader_400Regular.ttf",
  medium: "@expo-google-fonts/newsreader/500Medium/Newsreader_500Medium.ttf",
} as const;

/** The minimum iOS for the app and its widget extension. */
const IOS_DEPLOYMENT_TARGET = "18.0";

// iPhone Live Activities only: one card per server, started and updated by that server's pushes.
// Home-screen widgets stay removed, so the extension carries just the Live Activity layout.
const widgetsPlugin: NonNullable<ExpoConfig["plugins"]>[number] = [
  "expo-widgets",
  {
    bundleIdentifier: `${iosBundleIdentifier}.widgets`,
    groupIdentifier: `group.${iosBundleIdentifier}`,
    enablePushNotifications: true,
    // Frequent updates need the iOS entitlement to avoid early throttling.
    frequentUpdates: true,
    // Without it the extension targets iOS 16.4 while the app (and its pods) target 18.
    deploymentTarget: IOS_DEPLOYMENT_TARGET,
    enableAndroid: false,
    widgets: [],
  },
];

// Match iOS PostScript names on Android so RN and the native composer share fonts before runtime loading.

const config: ExpoConfig = {
  name: variant.appName,
  slug: "t3-code",
  platforms: ["ios", "android"],
  // The Mac still encodes pairing QR codes and dev-client launches with the old scheme.
  scheme: [variant.scheme, variant.legacyScheme],
  version: repoEnv.T3CODE_MOBILE_VERSION ?? "1.1.0",
  runtimeVersion: {
    // Skip costly fingerprinting on dev launches; preview and production OTAs require matching native projects.
    policy: runtimeVersionPolicy,
  },
  orientation: "portrait",
  icon: variant.assets.appIcon,
  userInterfaceStyle: "automatic",
  // Over-the-air updates stay off until PutmanCode has its own update server; upstream's would never match.
  updates: {
    enabled: Boolean(mobileUpdatesUrl) && repoEnv.T3CODE_MOBILE_UPDATES_ENABLED !== "0",
    ...(mobileUpdatesUrl ? { url: mobileUpdatesUrl } : {}),
    checkAutomatically: "ON_LOAD",
    fallbackToCacheTimeout: 0,
  },
  ios: {
    icon: variant.assets.iosIcon,
    ...(mobileBuildNumber ? { buildNumber: String(mobileBuildNumber) } : {}),
    supportsTablet: true,
    requireFullScreen: process.env.T3_SHOWCASE_CAPTURE_BUILD === "1",
    bundleIdentifier: iosBundleIdentifier,
    // Putman Technologies, LLC. Personal Teams cannot sign App Groups, Apple sign-in or push.
    appleTeamId: PUTMANCODE_APPLE_TEAM_ID,
    entitlements: {
      "keychain-access-groups": [`$(AppIdentifierPrefix)${variant.iosBundleIdentifier}`],
    },
    infoPlist: {
      CFBundleDisplayName: variant.displayName,
      CFBundleName: variant.displayName,
      UISupportedInterfaceOrientations: [
        "UIInterfaceOrientationPortrait",
        "UIInterfaceOrientationLandscapeLeft",
        "UIInterfaceOrientationLandscapeRight",
      ],
      NSAppTransportSecurity: {
        NSAllowsArbitraryLoads: true,
      },
      NSLocalNetworkUsageDescription:
        "Allow Stoke to connect to Stoke servers on your local network or tailnet.",
      // Built with the iOS 27 SDK, only view controllers can hide or style the status bar.
      UIViewControllerBasedStatusBarAppearance: true,
      NSPhotoLibraryAddUsageDescription:
        "Allow Stoke to save images and videos to your photo library.",
      // System picture in picture needs background audio to start and survive outside the app.
      UIBackgroundModes: ["audio"],
      ITSAppUsesNonExemptEncryption: false,
      // Capture builds disable multitasking because iPadOS otherwise ignores orientation requests.
      ...(process.env.T3_SHOWCASE_CAPTURE_BUILD === "1"
        ? {
            "UISupportedInterfaceOrientations~ipad": [
              "UIInterfaceOrientationPortrait",
              "UIInterfaceOrientationPortraitUpsideDown",
              "UIInterfaceOrientationLandscapeLeft",
              "UIInterfaceOrientationLandscapeRight",
            ],
          }
        : {}),
    },
  },
  android: {
    icon: variant.assets.appIcon,
    package: variant.androidPackage,
    ...(mobileBuildNumber ? { versionCode: mobileBuildNumber } : {}),
    ...(googleServicesFile ? { googleServicesFile } : {}),
    adaptiveIcon: {
      backgroundColor: variant.assets.androidAdaptiveBackgroundColor,
      ...(variant.assets.androidAdaptiveBackgroundImage
        ? { backgroundImage: variant.assets.androidAdaptiveBackgroundImage }
        : {}),
      foregroundImage: variant.assets.androidAdaptiveForeground,
      monochromeImage: variant.assets.androidMonochromeIcon,
    },
    // JS back dispatch needs RN's Android 16 shim and withAndroidPredictiveBackCompat on Android 13-15.
    predictiveBackGestureEnabled: true,
    // expo-sensors declares this for its pedometer, which the app does not use.
    blockedPermissions: ["android.permission.ACTIVITY_RECOGNITION"],
  },
  web: {
    favicon: variant.assets.appIcon,
  },
  plugins: [
    "expo-asset",
    [
      "expo-font",
      {
        ios: {
          fonts: [
            dmSansFonts.regular,
            dmSansFonts.medium,
            dmSansFonts.bold,
            mesloFonts.regular,
            mesloFonts.bold,
            newsreaderFonts.regular,
            newsreaderFonts.medium,
          ],
        },
        android: {
          fonts: [
            {
              fontFamily: "DMSans-Regular",
              fontDefinitions: [{ path: dmSansFonts.regular, weight: 400 }],
            },
            {
              fontFamily: "DMSans-Medium",
              fontDefinitions: [{ path: dmSansFonts.medium, weight: 500 }],
            },
            {
              fontFamily: "DMSans-Bold",
              // Android picks fallback glyphs (such as Vietnamese) at the requested weight, so bold text
              // asks for 700; the 400 entry lets a relative bold step (Typeface.BOLD) land on 700 too.
              fontDefinitions: [
                { path: dmSansFonts.bold, weight: 400 },
                { path: dmSansFonts.bold, weight: 700 },
              ],
            },
            {
              // One family for both weights, as on iOS, so fontWeight picks the bold file.
              fontFamily: "MesloLGS-NF-Regular",
              fontDefinitions: [
                { path: mesloFonts.regular, weight: 400 },
                { path: mesloFonts.bold, weight: 700 },
              ],
            },
            {
              fontFamily: "Newsreader-Regular",
              fontDefinitions: [{ path: newsreaderFonts.regular, weight: 400 }],
            },
            {
              fontFamily: "Newsreader-Medium",
              fontDefinitions: [{ path: newsreaderFonts.medium, weight: 500 }],
            },
          ],
        },
      },
    ],
    "expo-secure-store",
    "expo-sqlite",
    [
      "expo-notifications",
      {
        icon: variant.assets.androidNotificationIcon,
        color: variant.assets.androidNotificationColor,
        // Matches PUSH_ANDROID_CHANNEL_ID in @t3tools/contracts; the app creates it at launch.
        defaultChannel: "agent-alerts",
        // Adds the iOS push entitlement; App Store exports switch it to production. Personal Team
        // builds strip it again (withoutIosPersonalTeamCapabilities), as they cannot sign push.
        enableRemoteNotifications: true,
      },
    ],
    // Kept although PutmanCode sets no Clerk key: @clerk/expo and its native components stay autolinked,
    // and this plugin gives them the Android packaging exclusions and iOS setup they build with.
    // Gate Clerk here: withoutIosPersonalTeamCapabilities runs too early to strip its entitlement.
    ["@clerk/expo", { theme: "./clerk-theme.json", appleSignIn: !isIosPersonalTeamBuild }],
    "expo-web-browser",
    [
      "expo-audio",
      {
        microphonePermission: "Allow Stoke to use your microphone for voice input.",
        recordAudioAndroid: true,
        enableBackgroundPlayback: true,
        enableBackgroundRecording: false,
      },
    ],
    [
      "expo-camera",
      {
        cameraPermission:
          "Allow Stoke to use your camera to scan pairing QR codes and take photos to attach.",
        microphonePermission: false,
        barcodeScannerEnabled: true,
        recordAudioAndroid: false,
      },
    ],
    [
      "expo-image-picker",
      {
        photosPermission: false,
        // `false` makes this plugin add RECORD_AUDIO to blockedPermissions, breaking Android dictation.
        microphonePermission: "Allow Stoke to use your microphone for voice input.",
      },
    ],
    [
      "expo-splash-screen",
      {
        backgroundColor: "#f6f1e9",
        dark: {
          backgroundColor: "#121826",
        },
      },
    ],
    [
      "expo-build-properties",
      {
        android: {
          minSdkVersion: 24,
          // SDK 58 lacks Kotlin 2.3's runtime-inert annotation. R8 needs explicit InputMerger constructors for WorkManager.
          extraProguardRules: [
            "-dontwarn kotlin.MustUseReturnValues",
            "-keep class * extends androidx.work.InputMerger { <init>(); }",
          ].join("\n"),
        },
        ios: {
          deploymentTarget: IOS_DEPLOYMENT_TARGET,
          // AppCheckCore 11.3+ includes Swift and needs module maps for these Objective-C dependencies.
          extraPods: [
            { name: "GoogleUtilities", modular_headers: true },
            { name: "RecaptchaInterop", modular_headers: true },
          ],
        },
      },
    ],
    "./plugins/withIosCocoaPodsUuidCache.cjs",
    // Compile out the unused pedometer to avoid an iOS motion purpose string.
    ["expo-sensors", { motionPermission: false }],
    // Mods run in reverse order; expo-widgets must create and wipe the target before assets are added.
    // Only builds with Live Activities carry the extension (see iosLiveActivities).
    ...(iosLiveActivities ? ["./plugins/withWidgetLogoAsset.cjs", widgetsPlugin] : []),
    ["./plugins/withAndroidAppLabel.cjs", { label: variant.displayName }],
    "./plugins/withAndroidNetworkSecurityConfig.cjs",
    "./plugins/withAndroidGradleHeap.cjs",
    "./plugins/withAndroidInputBackground.cjs",
    "./plugins/withAndroidModernPopupMenu.cjs",
    "./plugins/withAndroidModernAlertDialog.cjs",
    "./plugins/withAndroidPredictiveBackCompat.cjs",
    // MainActivity mods run in reverse order; extend the tablet-orientation override.
    "./plugins/withAndroidWindowDisplayMetrics.cjs",
    "./plugins/withAndroidTabletOrientation.cjs",
    "./plugins/withAndroidFreshLaunchIntent.cjs",
    ...(isIosPersonalTeamBuild ? ["./plugins/withoutIosPersonalTeamCapabilities.cjs"] : []),
  ],
  extra: {
    appVariant: APP_VARIANT,
    iosPersonalTeamBuild: isIosPersonalTeamBuild,
    liveActivities: iosLiveActivities,
    relay: {
      url: repoEnv.T3CODE_RELAY_URL ?? null,
    },
    clerk: {
      publishableKey: repoEnv.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ?? null,
      jwtTemplate: repoEnv.EXPO_PUBLIC_CLERK_JWT_TEMPLATE ?? null,
    },
    // Clerk reads these exact names at prebuild. Omit unset values: manifest null becomes truthy {}.
    EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID: repoEnv.EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID,
    EXPO_PUBLIC_CLERK_GOOGLE_IOS_CLIENT_ID: repoEnv.EXPO_PUBLIC_CLERK_GOOGLE_IOS_CLIENT_ID,
    EXPO_PUBLIC_CLERK_GOOGLE_ANDROID_CLIENT_ID: repoEnv.EXPO_PUBLIC_CLERK_GOOGLE_ANDROID_CLIENT_ID,
    EXPO_PUBLIC_CLERK_GOOGLE_IOS_URL_SCHEME: repoEnv.EXPO_PUBLIC_CLERK_GOOGLE_IOS_URL_SCHEME,
    diagnosticsUrl,
    observability: {
      tracesUrl: repoEnv.PUTMANCODE_MOBILE_TRACE_URL ?? null,
      tracesDataset: repoEnv.PUTMANCODE_MOBILE_TRACE_DATASET ?? null,
      tracesToken: repoEnv.PUTMANCODE_MOBILE_TRACE_TOKEN ?? null,
    },
    eas: {
      projectId: "d763fcb8-d37c-41ea-a773-b54a0ab4a454",
      observe: { endpointUrl: observeEndpointUrl },
    },
  },
  owner: "pingdotgg",
  experiments: {
    // Metro only runs babel-plugin-react-compiler when this is set; see src/reactCompilerCoverage.test.ts.
    reactCompiler: true,
  },
};

export default config;
