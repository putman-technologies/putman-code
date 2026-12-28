import type { OrchestrationV2RunStatus } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

export const QUICK_REPLY_MAX_CHIPS = 4;
/** One chip says little that the composer's own suggestion does not, so fewer show none. */
export const QUICK_REPLY_MIN_CHIPS = 2;

export type QuickReplyChipId =
  | "suggestion"
  | "try-again"
  | "explain-failure"
  | "continue"
  | "summarize"
  | "run-tests"
  | "review-changes"
  | "open-pr";

export interface QuickReplyChip {
  readonly id: QuickReplyChipId;
  readonly label: string;
  /** What the chip puts in the composer. */
  readonly prompt: string;
}

export interface QuickReplyInput {
  /** The provider's predicted next prompt, when it offered one. */
  readonly suggestion: string | null;
  readonly latestRunStatus: OrchestrationV2RunStatus | null;
  /** The latest run changed files in the thread's folder or a tracked repository. */
  readonly latestRunChangedFiles: boolean;
  /** A git checkout the viewer may push from, with no pull request linked yet. */
  readonly canOpenPullRequest: boolean;
}

const CHIPS = {
  "try-again": {
    label: msg({ context: "quick reply after a failed run" })`Try again`,
    prompt: msg("Try that again."),
  },
  "explain-failure": {
    label: msg({ context: "quick reply after a failed run" })`What went wrong?`,
    prompt: msg("Explain what went wrong and how to fix it."),
  },
  continue: {
    label: msg({ context: "quick reply after a stopped run" })`Continue`,
    prompt: msg("Continue where you left off."),
  },
  summarize: {
    label: msg({ context: "quick reply after a stopped run" })`Sum up so far`,
    prompt: msg("Summarize what you have done so far and what is left."),
  },
  "run-tests": {
    label: msg({ context: "quick reply after a run changed files" })`Run the tests`,
    prompt: msg("Run the tests and fix any failures."),
  },
  "review-changes": {
    label: msg({ context: "quick reply after a run changed files" })`Review the changes`,
    prompt: msg("Review your changes for bugs and anything you missed."),
  },
  "open-pr": {
    label: msg({ context: "quick reply after a run changed files" })`Open a PR`,
    prompt: msg("Open a pull request for these changes."),
  },
} as const;

const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Follow-ups for the latest run, from what it did: the provider's own suggestion first, then
 * replies its outcome makes likely. Deterministic, so no model is asked.
 */
export function deriveQuickReplyChips(
  input: QuickReplyInput,
  resolve: MessageResolver = m,
): ReadonlyArray<QuickReplyChip> {
  const status = input.latestRunStatus;
  const ids: Array<Exclude<QuickReplyChipId, "suggestion">> = [];
  if (status === "failed") ids.push("try-again", "explain-failure");
  if (status === "interrupted" || status === "cancelled") {
    ids.push("continue");
    if (!input.latestRunChangedFiles) ids.push("summarize");
  }
  if (status !== "failed" && input.latestRunChangedFiles) {
    ids.push("run-tests", "review-changes");
    if (input.canOpenPullRequest) ids.push("open-pr");
  }
  const chips: Array<QuickReplyChip> = [];
  const suggestion = input.suggestion?.trim() ?? "";
  if (suggestion.length > 0) {
    chips.push({ id: "suggestion", label: suggestion, prompt: suggestion });
  }
  for (const id of ids) {
    const prompt = resolve(CHIPS[id].prompt);
    const label = resolve(CHIPS[id].label);
    // The provider sometimes predicts the same follow-up.
    if (chips.some((chip) => normalize(chip.prompt) === normalize(prompt))) continue;
    chips.push({ id, label, prompt });
  }
  const shown = chips.slice(0, QUICK_REPLY_MAX_CHIPS);
  return shown.length >= QUICK_REPLY_MIN_CHIPS ? shown : [];
}
