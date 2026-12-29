import type { PullRequestDetail, ShipDeploy, ShipEvent } from "@t3tools/contracts";

import {
  canPerformPullRequestAction,
  classifyPullRequestChecks,
  resolveThreadPanelPullRequestAction,
} from "../pullRequest/pullRequestDetail.logic";

/** What a chat's Merge button offers. */
export type ShipMergeState =
  /** Nothing to merge: no pull request and no work on a branch of its own. */
  | { readonly kind: "hidden" }
  /** The pull request is still loading. */
  | { readonly kind: "loading" }
  /** No pull request yet, but the chat's branch has work: commit, push and open one. */
  | { readonly kind: "open-pr" }
  | { readonly kind: "ready" }
  /** Checks still running; pressing it merges once they pass, when the repository allows. */
  | { readonly kind: "checks-running"; readonly canAutoMerge: boolean }
  | { readonly kind: "auto-merge-on" }
  | { readonly kind: "conflicts" }
  | { readonly kind: "failing-checks" }
  | { readonly kind: "draft" }
  /** Open, but GitHub will not merge it now: a review, a rule, or no permission. */
  | { readonly kind: "blocked" }
  | { readonly kind: "merged" }
  | { readonly kind: "closed" };

type MergeDetail = Pick<
  PullRequestDetail,
  | "state"
  | "isDraft"
  | "mergeability"
  | "capabilities"
  | "viewerPermissions"
  | "mergeCapabilities"
  | "checks"
  | "autoMergeEnabled"
>;

export function resolveShipMergeState(input: {
  /** The chat has a pull request: linked to the thread, or its branch's. */
  readonly hasPullRequest: boolean;
  /** The pull request's state from the thread's link, before its detail loads. */
  readonly linkedState: "open" | "closed" | "merged" | null;
  readonly detail: MergeDetail | null;
  /** The chat's checkout, or null when unknown. */
  readonly branch: { readonly isDefaultRef: boolean; readonly hasWork: boolean } | null;
}): ShipMergeState {
  if (!input.hasPullRequest) {
    return input.branch !== null && !input.branch.isDefaultRef && input.branch.hasWork
      ? { kind: "open-pr" }
      : { kind: "hidden" };
  }
  const detail = input.detail;
  if (detail === null) {
    if (input.linkedState === "merged") return { kind: "merged" };
    if (input.linkedState === "closed") return { kind: "closed" };
    return { kind: "loading" };
  }
  if (detail.state === "merged") return { kind: "merged" };
  if (detail.state === "closed") return { kind: "closed" };
  if (detail.autoMergeEnabled === true) return { kind: "auto-merge-on" };
  switch (resolveThreadPanelPullRequestAction(detail)) {
    case "resolve":
      return { kind: "conflicts" };
    case "fix":
      return { kind: "failing-checks" };
    case "ready":
      return { kind: "draft" };
    case "merge":
      return { kind: "ready" };
    default:
      break;
  }
  if (detail.isDraft) return { kind: "draft" };
  if (classifyPullRequestChecks(detail.checks) === "pending") {
    return {
      kind: "checks-running",
      canAutoMerge: canPerformPullRequestAction(detail, "enable-auto-merge"),
    };
  }
  return { kind: "blocked" };
}

/** A deploy's card tone: running, finished well, finished badly, or not followed. */
export type ShipDeployTone = "running" | "success" | "failure" | "unknown";

export function shipDeployTone(deploy: ShipDeploy): ShipDeployTone {
  if (deploy.status === "queued" || deploy.status === "in_progress") return "running";
  if (deploy.status === "unknown") return "unknown";
  return deploy.conclusion === "success" || deploy.conclusion === "skipped" ? "success" : "failure";
}

/** The environment a deploy names in its inputs, for "Deploying to production". */
export function shipDeployTarget(deploy: ShipDeploy): string | null {
  for (const key of ["environment", "env", "target", "stage"]) {
    const value = deploy.inputs[key]?.trim();
    if (value) return value;
  }
  return null;
}

/** The newest events first, at most `limit`. */
export function recentShipEvents(
  events: ReadonlyArray<ShipEvent>,
  limit: number,
): ReadonlyArray<ShipEvent> {
  return events.slice(-limit).toReversed();
}

/** The prompt that hands a failed deploy to the chat's agent. */
export function buildFixDeployPrompt(deploy: ShipDeploy): string {
  const run = deploy.runId === null ? deploy.url : `run ${deploy.runId} (${deploy.url})`;
  return [
    `The deploy workflow ${deploy.workflowFile} failed on ${deploy.ref}: ${run}.`,
    deploy.runId === null
      ? "Find the failed run on that page and read its logs."
      : `Read the failing jobs' logs with \`gh run view ${deploy.runId} --repo ${deploy.repository} --log-failed\`.`,
    "Find the cause, fix it, and tell me what you changed. Don't run the deploy again yourself.",
  ].join("\n\n");
}
