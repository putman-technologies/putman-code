import type { PlaybookExecutionFindings, PlaybookWorkflow } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  canRunPlaybookWorkflow,
  composePlaybookPrompt,
  consolidatePlaybookFindings,
  countFindingsBySeverity,
  extractCopyablePrompt,
  extractPromptParameters,
  fillPromptParameters,
  filterPlaybookWorkflows,
  parsePlaybookFindings,
  playbookFindingIssue,
} from "./playbook.ts";

const file = [
  "# Example review",
  "",
  "| Field | Value |",
  "|---|---|",
  "| ID | SEC-01 |",
  "",
  "## Copyable prompt",
  "",
  "Review [repo/ref] within [scope].",
  "",
  "### Inputs",
  "- Evidence: [links/criteria], see [the guide](https://example.com) and [scope].",
  "- [ ] checklist item, [x] done, footnote[^1]",
  "",
  "## Maintainer notes",
  "",
  "Not part of the prompt.",
].join("\n");

const workflow = (patch: Partial<PlaybookWorkflow>): PlaybookWorkflow => ({
  id: "SEC-01",
  kind: "workflow",
  title: "Session review",
  category: "security",
  version: "1.2.0",
  status: "approved",
  mode: "read-only",
  description: "Checks sessions and cookies.",
  path: "prompts/security/sec-01.md",
  replacedBy: null,
  suite: null,
  ...patch,
});

describe("extractCopyablePrompt", () => {
  it("takes the copyable section up to the next top-level heading", () => {
    const prompt = extractCopyablePrompt(file);
    expect(prompt.startsWith("Review [repo/ref]")).toBe(true);
    expect(prompt).toContain("### Inputs");
    expect(prompt).not.toContain("Maintainer notes");
  });

  it("reads a suite's coordinator prompt and falls back to the whole file", () => {
    expect(
      extractCopyablePrompt("# Suite\n\n## Copyable coordinator prompt\n\nCoordinate.\n"),
    ).toBe("Coordinate.");
    expect(extractCopyablePrompt("# Plain\n\nJust text.\n")).toBe("# Plain\n\nJust text.");
  });
});

describe("prompt parameters", () => {
  it("finds placeholders but not links, checkboxes or footnotes", () => {
    expect(extractPromptParameters(extractCopyablePrompt(file))).toEqual([
      { key: "repo/ref", occurrences: 1 },
      { key: "scope", occurrences: 2 },
      { key: "links/criteria", occurrences: 1 },
    ]);
  });

  it("fills values as plain text once and leaves blanks for later", () => {
    expect(
      fillPromptParameters("Review [repo/ref] in [scope] and [scope].", {
        "repo/ref": "acme/app@main [scope]",
        scope: "  ",
      }),
    ).toBe("Review acme/app@main [scope] in [scope] and [scope].");
  });
});

describe("composePlaybookPrompt", () => {
  it("adds provenance and the findings format around the filled prompt", () => {
    const text = composePlaybookPrompt({
      workflow: workflow({ status: "draft-review" }),
      revision: { repository: "example/playbook", commit: "0123456789abcdef0123" },
      prompt: "Review [repo/ref].",
      values: { "repo/ref": "acme/app" },
    });
    expect(text.split("\n")[0]).toBe(
      "Engineering Playbook SEC-01 v1.2.0 (draft-review) · example/playbook@0123456789ab",
    );
    expect(text).toContain("Review acme/app.");
    expect(text).toContain("`playbook-findings`");
    expect(text).toContain("never put secrets, credentials, tokens or patient data");
  });
});

describe("parsePlaybookFindings", () => {
  const reply = (body: string) => `Report.\n\n\`\`\`playbook-findings\n${body}\n\`\`\`\n`;

  it("reads the last findings block, clipping and normalising fields", () => {
    const parsed = parsePlaybookFindings(
      `${reply('{"findings":[{"title":"old"}]}')}\n${reply(
        JSON.stringify({
          findings: [
            {
              title: "  Missing CSRF check ",
              severity: "CRITICAL",
              confidence: "High",
              evidence: "x".repeat(5_000),
            },
            { title: "Odd", severity: "catastrophic" },
            { title: "   " },
          ],
        }),
      )}`,
      "run-1",
    );
    expect(parsed.state).toBe("parsed");
    if (parsed.state !== "parsed") return;
    expect(
      parsed.findings.map((finding) => [
        finding.key,
        finding.title,
        finding.severity,
        finding.confidence,
      ]),
    ).toEqual([
      ["run-1:0", "Missing CSRF check", "critical", "high"],
      ["run-1:1", "Odd", "info", "low"],
    ]);
    expect(parsed.findings[0]!.evidence).toHaveLength(4_000);
  });

  it("tells a reply without findings from one with a broken block", () => {
    expect(parsePlaybookFindings("No block here.", "k")).toEqual({ state: "none" });
    expect(parsePlaybookFindings(reply("{not json"), "k")).toEqual({
      state: "invalid",
      problem: "The findings block is not valid JSON.",
    });
    expect(parsePlaybookFindings(reply('{"items":[]}'), "k").state).toBe("invalid");
    expect(parsePlaybookFindings(reply('{"findings":[]}'), "k")).toEqual({
      state: "parsed",
      findings: [],
    });
  });
});

describe("findings reports", () => {
  const report = (
    workflowId: string,
    severities: ReadonlyArray<string>,
  ): PlaybookExecutionFindings => ({
    executionId: workflowId,
    workflowId,
    workflowTitle: `Workflow ${workflowId}`,
    threadId: null,
    state: "parsed",
    problem: null,
    findings: severities.map((severity, index) => ({
      key: `${workflowId}:${index}`,
      title: `${severity} finding`,
      severity: severity as never,
      confidence: "medium",
      evidence: "",
      impact: "Data exposure",
      recommendation: "",
      acceptanceTest: "",
    })),
  });

  it("orders consolidated findings by severity and counts them", () => {
    const all = consolidatePlaybookFindings([
      report("A", ["low", "critical"]),
      report("B", ["high", "info"]),
    ]);
    expect(all.map((finding) => [finding.report.workflowId, finding.severity])).toEqual([
      ["A", "critical"],
      ["B", "high"],
      ["A", "low"],
      ["B", "info"],
    ]);
    expect(countFindingsBySeverity(all)).toEqual({
      critical: 1,
      high: 1,
      medium: 0,
      low: 1,
      info: 1,
    });
  });

  it("turns a finding into an issue that marks it as advisory", () => {
    const issue = playbookFindingIssue(report("A", ["high"]).findings[0]!, report("A", []));
    expect(issue.title).toBe("[high] high finding");
    expect(issue.body).toContain("### Impact\n\nData exposure");
    expect(issue.body).not.toContain("### Evidence");
    expect(issue.body).toContain("need human review");
  });
});

describe("library filters", () => {
  const workflows = [
    workflow({ id: "SEC-01" }),
    workflow({
      id: "API-01",
      title: "Rate limits",
      category: "backend-api",
      description: "Throttling.",
    }),
    workflow({ id: "SEC-02", status: "deprecated", replacedBy: "SEC-01" }),
  ];

  it("matches every word and hides retired workflows by default", () => {
    const ids = (filter: Parameters<typeof filterPlaybookWorkflows>[1]) =>
      filterPlaybookWorkflows(workflows, filter).map((entry) => entry.id);
    expect(ids({ query: "", category: null, statuses: new Set(["approved"]) })).toEqual([
      "SEC-01",
      "API-01",
    ]);
    expect(ids({ query: "rate THROTTLING", category: null, statuses: null })).toEqual(["API-01"]);
    expect(ids({ query: "", category: "security", statuses: null })).toEqual(["SEC-01", "SEC-02"]);
  });

  it("lets only allowed sessions run drafts, and nobody run retired or rejected work", () => {
    const member = { canRun: true, canRunDrafts: false };
    expect(canRunPlaybookWorkflow({ status: "approved" }, member)).toBe(true);
    expect(canRunPlaybookWorkflow({ status: "draft-review" }, member)).toBe(false);
    expect(
      canRunPlaybookWorkflow({ status: "draft-review" }, { canRun: true, canRunDrafts: true }),
    ).toBe(true);
    expect(
      canRunPlaybookWorkflow({ status: "deprecated" }, { canRun: true, canRunDrafts: true }),
    ).toBe(false);
    expect(
      canRunPlaybookWorkflow({ status: "rejected" }, { canRun: true, canRunDrafts: true }),
    ).toBe(false);
    expect(
      canRunPlaybookWorkflow({ status: "approved" }, { canRun: false, canRunDrafts: false }),
    ).toBe(false);
  });
});
