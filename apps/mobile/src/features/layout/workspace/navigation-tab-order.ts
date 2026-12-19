import { msg, type Msg } from "gt-react-native";

/** Chats, Brain, Tasks and PRs fill the tab bar; the rest open from More. */
export const NAVIGATION_TAB_ORDER = [
  "threads",
  "brain",
  "tasks",
  "pullRequests",
  "issues",
  "usage",
] as const;
/** Built, but left out of the tab bar and More while workflows are a soft launch on web. */
type UnlistedTab = "workflows";
export type NavigationTab = (typeof NAVIGATION_TAB_ORDER)[number] | UnlistedTab;

/** Slots the phone's tab bar has before More; the Android tablet rail has one more. */
export const NAVIGATION_BAR_CAPACITY = 4;

const PAGE_TABS = ["brain", "tasks", "usage", "workflows"] as const;
export type PageTab = (typeof PAGE_TABS)[number];

/** Tabs that show a single page instead of a list beside a detail column. */
export function isPageTab(tab: unknown): tab is PageTab {
  return PAGE_TABS.some((page) => page === tab);
}

export const NAVIGATION_TAB_LABELS: Readonly<Record<NavigationTab, string | Msg>> = {
  threads: msg({ context: "navigation tab, list of chat threads" })`Chats`,
  brain: msg({ context: "navigation tab, the Second Brain notes library" })`Brain`,
  tasks: msg({ context: "navigation tab, the Linear task board" })`Tasks`,
  pullRequests: msg({ context: "navigation tab, pull requests" })`PRs`,
  issues: msg({ context: "navigation tab, issues from an issue tracker" })`Issues`,
  workflows: msg({ context: "navigation tab, durable workflow runs" })`Workflows`,
  usage: msg({ context: "navigation tab, provider usage limits" })`Usage`,
};

/** The tabs the bar shows before More. */
export function visibleNavigationTabs(
  capacity = NAVIGATION_BAR_CAPACITY,
): readonly NavigationTab[] {
  return NAVIGATION_TAB_ORDER.slice(0, capacity);
}

/** The tabs the bar leaves out, which More opens. */
export function overflowNavigationTabs(
  capacity = NAVIGATION_BAR_CAPACITY,
): readonly NavigationTab[] {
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
