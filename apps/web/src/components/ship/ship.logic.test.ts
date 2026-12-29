import type { PullRequestCheck, ShipDeploy, ShipEvent } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFixDeployPrompt,
  recentShipEvents,
  resolveShipMergeState,
  shipDeployTarget,
  shipDeployTone,
} from "./ship.logic";

type Detail = NonNullable<Parameters<typeof resolveShipMergeState>[0]["detail"]>;

const check = (status: PullRequestCheck["status"]): PullRequestCheck => ({
  name: "ci",
  status,
  description: null,
  url: null,
});

const openDetail = (overrides: Partial<Detail> = {}): Detail =>
  ({
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    capabilities: {
      actions: ["merge", "ready", "enable-auto-merge"],
      mergeMethods: ["merge", "squash"],
    },
    viewerPermissions: { actions: ["merge", "ready", "enable-auto-merge"] },
    mergeCapabilities: { merge: true, squash: true, rebase: false },
    checks: [check("success")],
    autoMergeEnabled: false,
    ...overrides,
  }) as Detail;

const withPullRequest = (
  detail: Detail | null,
  linkedState: "open" | "closed" | "merged" | null = "open",
) => resolveShipMergeState({ hasPullRequest: true, linkedState, detail, branch: null });

describe("the chat's Merge button", () => {
  it("offers to open a pull request only for work on a branch of its own", () => {
    const state = (branch: { isDefaultRef: boolean; hasWork: boolean } | null) =>
      resolveShipMergeState({ hasPullRequest: false, linkedState: null, detail: null, branch })
        .kind;
    expect(state({ isDefaultRef: false, hasWork: true })).toBe("open-pr");
    expect(state({ isDefaultRef: false, hasWork: false })).toBe("hidden");
    expect(state({ isDefaultRef: true, hasWork: true })).toBe("hidden");
    expect(state(null)).toBe("hidden");
  });

  it("uses the thread's link until the detail loads", () => {
    expect(withPullRequest(null, "open").kind).toBe("loading");
    expect(withPullRequest(null, "merged").kind).toBe("merged");
    expect(withPullRequest(null, "closed").kind).toBe("closed");
  });

  it("reads what GitHub allows from the detail", () => {
    expect(withPullRequest(openDetail()).kind).toBe("ready");
    expect(withPullRequest(openDetail({ state: "merged" })).kind).toBe("merged");
    expect(withPullRequest(openDetail({ autoMergeEnabled: true })).kind).toBe("auto-merge-on");
    expect(withPullRequest(openDetail({ mergeability: "conflicting" })).kind).toBe("conflicts");
    expect(withPullRequest(openDetail({ checks: [check("failure")] })).kind).toBe("failing-checks");
    expect(withPullRequest(openDetail({ isDraft: true })).kind).toBe("draft");
  });

  it("waits on running checks, merging after them when auto-merge is allowed", () => {
    expect(withPullRequest(openDetail({ checks: [check("pending")] }))).toEqual({
      kind: "checks-running",
      canAutoMerge: true,
    });
    expect(
      withPullRequest(
        openDetail({
          checks: [check("pending")],
          viewerPermissions: { actions: ["merge"] } as unknown as Detail["viewerPermissions"],
        }),
      ),
    ).toEqual({ kind: "checks-running", canAutoMerge: false });
  });

  it("is blocked when the viewer may not merge", () => {
    expect(
      withPullRequest(
        openDetail({
          viewerPermissions: { actions: [] } as unknown as Detail["viewerPermissions"],
        }),
      ).kind,
    ).toBe("blocked");
  });
});

const deploy = (overrides: Partial<ShipDeploy> = {}): ShipDeploy => ({
  repository: "acme/web",
  workflowId: 45,
  workflowName: "Deploy",
  workflowFile: "deploy.yml",
  ref: "main",
  inputs: {},
  runId: 17,
  runNumber: 482,
  url: "https://github.com/acme/web/actions/runs/17",
  status: "completed",
  conclusion: "success",
  completedAt: null,
  ...overrides,
});

describe("deploy cards", () => {
  it("maps a run onto a tone", () => {
    expect(shipDeployTone(deploy({ status: "queued", conclusion: null }))).toBe("running");
    expect(shipDeployTone(deploy({ status: "in_progress", conclusion: null }))).toBe("running");
    expect(shipDeployTone(deploy())).toBe("success");
    expect(shipDeployTone(deploy({ conclusion: "skipped" }))).toBe("success");
    expect(shipDeployTone(deploy({ conclusion: "failure" }))).toBe("failure");
    expect(shipDeployTone(deploy({ conclusion: "cancelled" }))).toBe("failure");
    expect(shipDeployTone(deploy({ status: "unknown", runId: null }))).toBe("unknown");
  });

  it("names the target from the usual input names", () => {
    expect(shipDeployTarget(deploy({ inputs: { environment: " production " } }))).toBe(
      "production",
    );
    expect(shipDeployTarget(deploy({ inputs: { stage: "beta", debug: "true" } }))).toBe("beta");
    expect(shipDeployTarget(deploy({ inputs: { environment: "  " } }))).toBeNull();
  });

  it("asks the agent to read the failed run's logs without deploying again", () => {
    const prompt = buildFixDeployPrompt(deploy({ conclusion: "failure" }));
    expect(prompt).toContain("gh run view 17 --repo acme/web --log-failed");
    expect(prompt).toContain("Don't run the deploy again yourself.");
    expect(buildFixDeployPrompt(deploy({ runId: null }))).toContain(
      "https://github.com/acme/web/actions/runs/17",
    );
  });

  it("shows the newest events first, up to the limit", () => {
    const events = ["a", "b", "c", "d"].map((eventId) => ({ eventId }) as unknown as ShipEvent);
    expect(recentShipEvents(events, 3).map((event) => event.eventId)).toEqual(["d", "c", "b"]);
  });
});
