import { NAVIGATION_TAB_LABELS, type NavigationTab } from "./navigation-tab-order";
import type { AppSymbolName } from "../../../components/ui/AppSymbol";
import { PullRequestGlyph } from "../../pull-requests/pullRequestGlyphs";

export const WORKSPACE_TAB_LABELS = NAVIGATION_TAB_LABELS;

export const NAVIGATION_TAB_ICONS = {
  threads: "text.bubble",
  brain: "brain",
  tasks: "square.split.2x1",
  pullRequests: PullRequestGlyph.pullRequest,
  issues: "git.issue",
  workflows: "point.3.connected.trianglepath.dotted",
  usage: "chart.bar.xaxis",
} as const satisfies Readonly<Record<NavigationTab, AppSymbolName>>;
