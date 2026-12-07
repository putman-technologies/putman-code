import { describe, expect, it } from "vite-plus/test";
import { isTasksNavigationUrl, linearBoardUrl, linearWorkspaceLinkUrl } from "./linearBoard.ts";

describe("Linear board shortcuts", () => {
  it("preserves a private custom view and its filters", () => {
    const board = "https://linear.app/example/view/view-id?grouping=status#board";
    expect(linearBoardUrl(" " + board + " ")).toBe(board);
  });
  it("keeps HTTPS sign-in and issue navigation inside Tasks and rejects app handoffs", () => {
    expect(isTasksNavigationUrl("https://linear.app/example/issue/ENG-7")).toBe(true);
    expect(isTasksNavigationUrl("https://login.microsoftonline.com/common/oauth2/authorize")).toBe(
      true,
    );
    for (const url of [
      "linear://example/issue/ENG-7",
      "intent://linear.app",
      "file:///tmp/a",
      "javascript:void(0)",
      "http://linear.app",
      "https://user:pw@linear.app",
    ]) {
      expect(isTasksNavigationUrl(url)).toBe(false);
    }
  });

  it.each([
    "file:///etc/hosts",
    "https://linear.app.example.org/org/view/123",
    "https://me:pw@linear.app/org/view/123",
    "http://linear.app/org/view/123",
    "https://linear.app:8080/org/view/123",
    "https://linear.app/org",
  ])("rejects %s", (url) => expect(linearBoardUrl(url)).toBeNull());
});

describe("linearWorkspaceLinkUrl", () => {
  it.each([
    "https://linear.app/example/issue/ENG-7/fix-the-thing",
    "https://linear.app/example/project/launch-abc123/overview",
    "https://linear.app/example/team/ENG/active",
    "https://linear.app/example/view/view-id?grouping=status",
  ])("opens %s in Tasks", (url) => {
    expect(linearWorkspaceLinkUrl(url)).toBe(url);
  });

  it.each([
    "https://linear.app/oauth/authorize?client_id=abc",
    "https://linear.app/login",
    "https://linear.app/changelog/2026-12-01-release",
    "https://linear.app/example",
    "http://linear.app/example/issue/ENG-7",
    "https://example.com/example/issue/ENG-7",
  ])("leaves %s to the system browser", (url) => {
    expect(linearWorkspaceLinkUrl(url)).toBeNull();
  });
});
