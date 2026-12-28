import { describe, expect, it } from "vite-plus/test";

import { deriveQuickReplyChips, type QuickReplyInput } from "./quickReplyChips.logic";

const base: QuickReplyInput = {
  suggestion: null,
  latestRunStatus: "completed",
  latestRunChangedFiles: false,
  canOpenPullRequest: false,
};

const ids = (input: Partial<QuickReplyInput>) =>
  deriveQuickReplyChips({ ...base, ...input }).map((chip) => chip.id);

describe("deriveQuickReplyChips", () => {
  it("offers tests, a review and a pull request after a run that changed files", () => {
    expect(ids({ latestRunChangedFiles: true, canOpenPullRequest: true })).toEqual([
      "run-tests",
      "review-changes",
      "open-pr",
    ]);
  });

  it("leaves out the pull request where one cannot be opened", () => {
    expect(ids({ latestRunChangedFiles: true })).toEqual(["run-tests", "review-changes"]);
  });

  it("puts the provider's suggestion first and stops at four", () => {
    const chips = deriveQuickReplyChips({
      ...base,
      suggestion: "  Try a light theme  ",
      latestRunChangedFiles: true,
      canOpenPullRequest: true,
    });
    expect(chips.map((chip) => chip.id)).toEqual([
      "suggestion",
      "run-tests",
      "review-changes",
      "open-pr",
    ]);
    expect(chips[0]).toEqual({
      id: "suggestion",
      label: "Try a light theme",
      prompt: "Try a light theme",
    });
  });

  it("drops a chip the suggestion already says", () => {
    expect(
      ids({ suggestion: "run the tests and fix any failures.", latestRunChangedFiles: true }),
    ).toEqual(["suggestion", "review-changes"]);
  });

  it("offers a retry and an explanation after a failure", () => {
    expect(ids({ latestRunStatus: "failed", latestRunChangedFiles: true })).toEqual([
      "try-again",
      "explain-failure",
    ]);
  });

  it("offers to continue a stopped run", () => {
    expect(ids({ latestRunStatus: "interrupted" })).toEqual(["continue", "summarize"]);
    expect(ids({ latestRunStatus: "cancelled", latestRunChangedFiles: true })).toEqual([
      "continue",
      "run-tests",
      "review-changes",
    ]);
  });

  it("shows nothing when only one follow-up applies", () => {
    expect(ids({ suggestion: "Ship it" })).toEqual([]);
    expect(ids({})).toEqual([]);
    expect(ids({ latestRunStatus: null })).toEqual([]);
  });

  it("puts each chip's prompt in the composer, not its label", () => {
    const [tests] = deriveQuickReplyChips({ ...base, latestRunChangedFiles: true });
    expect(tests).toEqual({
      id: "run-tests",
      label: "Run the tests",
      prompt: "Run the tests and fix any failures.",
    });
  });
});
