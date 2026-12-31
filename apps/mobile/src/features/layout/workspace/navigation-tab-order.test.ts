import { describe, expect, it } from "vite-plus/test";
import {
  isPageTab,
  overflowNavigationTabs,
  selectedNavigationTab,
  visibleNavigationTabs,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("shows Chats and Usage, as the desktop sidebar does, with nothing left for More", () => {
    expect(visibleNavigationTabs()).toEqual(["threads", "usage"]);
    expect(overflowNavigationTabs()).toEqual([]);
    expect(visibleNavigationTabs(1)).toEqual(["threads"]);
    expect(overflowNavigationTabs(1)).toEqual(["usage"]);
  });

  it("selects More while it is open or showing a tab the bar leaves out", () => {
    expect(selectedNavigationTab("threads", true)).toBe("settings");
    expect(selectedNavigationTab("usage", false)).toBe("usage");
    expect(selectedNavigationTab("brain", false)).toBe("settings");
    expect(selectedNavigationTab("usage", false, 1)).toBe("settings");
  });

  it("treats Brain, Tasks, Usage and Workflows as single pages", () => {
    expect(
      ["threads", "brain", "tasks", "pullRequests", "issues", "workflows", "usage"].filter(
        isPageTab,
      ),
    ).toEqual(["brain", "tasks", "workflows", "usage"]);
  });
});
