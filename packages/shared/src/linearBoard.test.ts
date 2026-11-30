import { describe, expect, it } from "vite-plus/test";
import { isTasksNavigationUrl, linearBoardUrl } from "./linearBoard.ts";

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
