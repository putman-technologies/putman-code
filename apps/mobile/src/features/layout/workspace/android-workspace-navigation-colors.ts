import {
  flattenThemeColor,
  themeColorWithContrast,
  type MobileThemeVariables,
} from "../../../lib/mobileTheme";

/** The tab bar and tablet rail share the theme's navigation bar, navy in PutmanCode. */
export function androidWorkspaceNavigationColors(colors: MobileThemeVariables) {
  const containerColor = flattenThemeColor(colors["--color-nav-bar"], colors["--color-screen"]);
  const indicatorColor = themeColorWithContrast(
    flattenThemeColor(colors["--color-nav-bar-indicator"], containerColor),
    containerColor,
    1.5,
  );
  return {
    containerColor,
    indicatorColor,
    selectedColor: themeColorWithContrast(
      flattenThemeColor(colors["--color-nav-bar-foreground"], indicatorColor),
      [indicatorColor, containerColor],
    ),
    unselectedColor: themeColorWithContrast(
      flattenThemeColor(colors["--color-nav-bar-muted"], containerColor),
      containerColor,
    ),
  };
}
