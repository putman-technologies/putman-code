import { describe, expect, it } from "vite-plus/test";
import {
  isPageTab,
  overflowNavigationTabs,
  selectedNavigationTab,
  visibleNavigationTabs,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("fills the bar with Chats, Brain, Tasks and PRs and leaves the rest to More", () => {
    expect(visibleNavigationTabs()).toEqual(["threads", "brain", "tasks", "pullRequests"]);
    expect(overflowNavigationTabs()).toEqual(["issues", "usage"]);
    expect(visibleNavigationTabs(5)).toEqual([
      "threads",
      "brain",
      "tasks",
      "pullRequests",
      "issues",
    ]);
  });

  it("selects More while it is open or showing a tab the bar leaves out", () => {
    expect(selectedNavigationTab("threads", true)).toBe("settings");
    expect(selectedNavigationTab("brain", false)).toBe("brain");
    expect(selectedNavigationTab("usage", false)).toBe("settings");
    expect(selectedNavigationTab("workflows", false)).toBe("settings");
    expect(selectedNavigationTab("issues", false, 5)).toBe("issues");
  });

  it("treats Brain, Tasks, Usage and Workflows as single pages", () => {
    expect(
      ["threads", "brain", "tasks", "pullRequests", "issues", "workflows", "usage"].filter(
        isPageTab,
      ),
    ).toEqual(["brain", "tasks", "workflows", "usage"]);
  });
});
