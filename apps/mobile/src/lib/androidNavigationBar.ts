import { requireNativeModule } from "expo";
import { Platform } from "react-native";

// The system navigation bar sits over whatever is at the bottom: the theme's light or dark page,
// or the navy tab bar. Both the theme and the tab bar report here so neither overwrites the other.
let themeIsLight = true;
let darkBarsShowing = 0;

function applyNavigationBarStyle() {
  if (Platform.OS !== "android") return;
  void requireNativeModule<{ setNavigationBarStyle(light: boolean): Promise<void> }>(
    "T3NativeControls",
  ).setNavigationBarStyle(themeIsLight && darkBarsShowing === 0);
}

export function setNavigationBarThemeAppearance(appearance: "light" | "dark") {
  themeIsLight = appearance === "light";
  applyNavigationBarStyle();
}

/** Keeps the system bar's icons light while a dark bar is behind them; returns the release. */
export function holdDarkNavigationBar(): () => void {
  darkBarsShowing += 1;
  applyNavigationBarStyle();
  return () => {
    darkBarsShowing -= 1;
    applyNavigationBarStyle();
  };
}
