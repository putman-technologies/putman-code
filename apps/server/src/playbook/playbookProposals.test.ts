import { describe, expect, it } from "@effect/vitest";

import { bumpVersion, planPlaybookProposal } from "./playbookProposals.ts";
import { fixtureCatalog, fixturePrompt, fixtureWorkflow } from "./playbookFixtures.ts";

const rawCatalog = fixtureCatalog(
  [
    { ...fixtureWorkflow({ id: "SEC-01", status: "draft-review" }), owner: "platform" },
    fixtureWorkflow({ id: "SEC-02" }),
  ],
  { updated: "2026-12-01" },
);
const prompts = new Map([
  ["prompts/security/sec-01.md", fixturePrompt("SEC-01", { status: "Draft review" })],
  ["prompts/security/sec-02.md", fixturePrompt("SEC-02")],
]);
const plan = (change: Parameters<typeof planPlaybookProposal>[0]["change"]) =>
  planPlaybookProposal({ rawCatalog, promptAt: (path) => prompts.get(path), change });

describe("bumpVersion", () => {
  it.each([
    ["1.2.3", "patch", "1.2.4"],
    ["1.2.3", "minor", "1.3.0"],
    ["1.2.3", "major", "2.0.0"],
    ["1.2.3", "none", "1.2.3"],
  ] as const)("%s %s → %s", (version, bump, expected) => {
    expect(bumpVersion(version, bump)).toBe(expected);
  });
});

describe("planPlaybookProposal", () => {
  it("approves a workflow in the catalog and its prompt file together", () => {
    const result = plan({
      kind: "update",
      workflowId: "SEC-01",
      status: "approved",
      bump: "minor",
      note: "Reviewed.",
    });
    if (!result.ok) throw new Error(result.problem);
    expect(result.plan.title).toBe("Approve SEC-01 (v1.0.0 → v1.1.0)");
    expect(result.plan.changes).toEqual([
      "Version 1.0.0 → 1.1.0",
      "Status draft-review → approved",
    ]);
    const [catalog, prompt] = result.plan.files;
    expect(catalog!.path).toBe("catalog.json");
    const written = JSON.parse(catalog!.content);
    expect(written.updated).toBe("2026-12-01");
    expect(written.workflows[0]).toMatchObject({
      id: "SEC-01",
      status: "approved",
      version: "1.1.0",
      owner: "platform",
    });
    // Indentation and the trailing newline follow the file.
    expect(catalog!.content.startsWith('{\n  "name"')).toBe(true);
    expect(catalog!.content.endsWith("}\n")).toBe(true);
    expect(prompt).toEqual({
      path: "prompts/security/sec-01.md",
      content: expect.stringContaining("| Version | 1.1.0 |"),
    });
    expect(prompt!.content).toContain("| Status | Approved |");
  });

  it("retires a workflow with its replacement", () => {
    const result = plan({
      kind: "update",
      workflowId: "SEC-01",
      status: "deprecated",
      replacedBy: "SEC-02",
      bump: "none",
      note: "Superseded.",
    });
    if (!result.ok) throw new Error(result.problem);
    expect(result.plan.title).toBe("Retire SEC-01");
    expect(JSON.parse(result.plan.files[0]!.content).workflows[0].replacedBy).toBe("SEC-02");
    expect(result.plan.files[1]!.content).toContain("| Status | Retired. Replaced by SEC-02 |");
  });

  it("adds a new workflow in review with its prompt file", () => {
    const result = plan({
      kind: "create",
      workflowId: "SEC-03",
      title: "Session handling review",
      description: "Checks sessions.",
      category: "security",
      mode: "read-only",
      body: "Review [repository] sessions.",
      note: "New check.",
    });
    if (!result.ok) throw new Error(result.problem);
    const entry = JSON.parse(result.plan.files[0]!.content).workflows[2];
    expect(entry).toMatchObject({
      id: "SEC-03",
      status: "draft-review",
      version: "1.0.0",
      path: "prompts/security/session-handling-review.md",
    });
    expect(result.plan.files[1]!.path).toBe("prompts/security/session-handling-review.md");
    expect(result.plan.files[1]!.content).toContain("| ID | SEC-03 |");
    expect(result.plan.files[1]!.content).toContain("Review [repository] sessions.");
  });

  it("updates a category title", () => {
    const result = plan({
      kind: "category",
      categoryId: "security",
      title: "Security",
      note: "Rename.",
    });
    if (!result.ok) throw new Error(result.problem);
    expect(JSON.parse(result.plan.files[0]!.content).categories).toEqual([
      { id: "security", title: "Security" },
    ]);
    expect(result.plan.files).toHaveLength(1);
  });

  it("refuses proposals that change nothing, collide or break the catalog", () => {
    expect(plan({ kind: "update", workflowId: "SEC-02", bump: "none", note: "x" })).toEqual({
      ok: false,
      problem: "The proposal changes nothing.",
    });
    expect(plan({ kind: "update", workflowId: "NOPE-01", bump: "patch", note: "x" })).toMatchObject(
      {
        ok: false,
      },
    );
    expect(
      plan({
        kind: "create",
        workflowId: "SEC-02",
        title: "Again",
        description: "x",
        category: "security",
        mode: "read-only",
        body: "x",
        note: "x",
      }),
    ).toEqual({ ok: false, problem: "SEC-02 is already in the catalog." });
    expect(
      plan({
        kind: "update",
        workflowId: "SEC-01",
        replacedBy: "NOPE-01",
        bump: "none",
        note: "x",
      }),
    ).toEqual({
      ok: false,
      problem: "Workflow SEC-01 is replaced by NOPE-01, which is not listed.",
    });
  });
});
