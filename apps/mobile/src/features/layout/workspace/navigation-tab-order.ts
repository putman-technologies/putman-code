import { msg } from "gt-react-native";

/** Chats, Brain, Tasks and PRs fill the tab bar; the rest open from More. */
export const NAVIGATION_TAB_ORDER = [
  "threads",
  "brain",
  "tasks",
  "pullRequests",
  "issues",
  "usage",
] as const;
export type NavigationTab = (typeof NAVIGATION_TAB_ORDER)[number];

/** Slots the phone's tab bar has before More; the Android tablet rail has one more. */
export const NAVIGATION_BAR_CAPACITY = 4;

const PAGE_TABS = ["brain", "tasks", "usage"] as const;
export type PageTab = (typeof PAGE_TABS)[number];

/** Tabs that show a single page instead of a list beside a detail column. */
export function isPageTab(tab: unknown): tab is PageTab {
  return PAGE_TABS.some((page) => page === tab);
}

export const NAVIGATION_TAB_LABELS: Readonly<Record<NavigationTab, string>> = {
  threads: msg("Chats", { $context: "navigation tab, list of chat threads" }),
  brain: msg("Brain", { $context: "navigation tab, the Second Brain notes library" }),
  tasks: msg("Tasks", { $context: "navigation tab, the Linear task board" }),
  pullRequests: msg("PRs", { $context: "navigation tab, pull requests" }),
  issues: msg("Issues", { $context: "navigation tab, issues from an issue tracker" }),
  usage: msg("Usage", { $context: "navigation tab, provider usage limits" }),
};

export function visibleNavigationTabs(capacity = NAVIGATION_BAR_CAPACITY) {
  return NAVIGATION_TAB_ORDER.slice(0, capacity);
}

export function overflowNavigationTabs(capacity = NAVIGATION_BAR_CAPACITY) {
  return NAVIGATION_TAB_ORDER.slice(capacity);
}

/** More stays selected while its page or a tab it opened is showing. */
export function selectedNavigationTab(
  selected: NavigationTab,
  moreOpen: boolean,
  capacity = NAVIGATION_BAR_CAPACITY,
): NavigationTab | "settings" {
  return moreOpen || !visibleNavigationTabs(capacity).includes(selected) ? "settings" : selected;
}
