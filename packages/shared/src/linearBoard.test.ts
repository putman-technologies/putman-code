import { describe, expect, it } from "vite-plus/test";
import { linearBoardUrl } from "./linearBoard.ts";

describe("Linear board shortcuts", () => {
  it("preserves a private custom view and its filters", () => {
    const board = "https://linear.app/example/view/view-id?grouping=status#board";
    expect(linearBoardUrl(" " + board + " ")).toBe(board);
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
