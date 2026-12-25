import type { PlaybookExecution, PlaybookWorkflow, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  canCancelAssessment,
  canContinueAssessment,
  groupExecutionsByPhase,
  playbookTabWorkflows,
  servesPlaybook,
} from "./playbookPresentation";

const workflow = (id: string, overrides: Partial<PlaybookWorkflow> = {}): PlaybookWorkflow => ({
  id,
  kind: "workflow",
  title: `Workflow ${id}`,
  category: "security",
  version: "1.0.0",
  status: "approved",
  mode: "read-only",
  description: "",
  path: `prompts/security/${id.toLowerCase()}.md`,
  replacedBy: null,
  suite: null,
  ...overrides,
});

const execution = (executionId: string, phaseId: string | null): PlaybookExecution => ({
  executionId,
  workflowId: "SEC-001",
  workflowTitle: "Workflow",
  workflowVersion: "1.0.0",
  commit: "abc",
  projectId: "project" as ProjectId,
  threadId: null,
  assessmentId: "assessment",
  phaseId,
  status: "queued",
  createdAt: "2026-12-25T00:00:00Z",
  updatedAt: "2026-12-25T00:00:00Z",
  mine: true,
});

const library = {
  workflows: [
    workflow("SEC-001", { title: "Secrets scan" }),
    workflow("SEC-002", { status: "draft-review", title: "Auth review" }),
    workflow("SEC-003", { status: "deprecated", title: "Old scan" }),
    workflow("OPS-001", { category: "ops", title: "Backups" }),
  ],
  favorites: ["SEC-003", "OPS-001"],
  recent: [
    { workflowId: "SEC-001", usedAt: "2026-12-20T10:00:00Z" },
    { workflowId: "OPS-001", usedAt: "2026-12-24T10:00:00+02:00" },
    { workflowId: "SEC-001", usedAt: "2026-12-24T09:00:00Z" },
    { workflowId: "GONE-001", usedAt: "2026-12-25T09:00:00Z" },
  ],
};
const noFilter = { query: "", category: null, showRetired: false };
const ids = (workflows: ReadonlyArray<PlaybookWorkflow>) => workflows.map((entry) => entry.id);

describe("playbookTabWorkflows", () => {
  it("hides retired workflows from the library unless asked", () => {
    expect(ids(playbookTabWorkflows(library, "library", noFilter))).toEqual([
      "SEC-001",
      "SEC-002",
      "OPS-001",
    ]);
    expect(
      ids(playbookTabWorkflows(library, "library", { ...noFilter, showRetired: true })),
    ).toEqual(["SEC-001", "SEC-002", "SEC-003", "OPS-001"]);
  });

  it("keeps retired favorites so they can be seen and removed", () => {
    expect(ids(playbookTabWorkflows(library, "favorites", noFilter))).toEqual([
      "SEC-003",
      "OPS-001",
    ]);
  });

  it("lists recent workflows once, newest use first, skipping ones no longer in the catalog", () => {
    // 2026-12-24T10:00+02:00 is 08:00Z, an hour before SEC-001's latest use.
    expect(ids(playbookTabWorkflows(library, "recent", noFilter))).toEqual(["SEC-001", "OPS-001"]);
  });

  it("applies the search and category to every workflow tab", () => {
    expect(ids(playbookTabWorkflows(library, "library", { ...noFilter, query: "scan" }))).toEqual([
      "SEC-001",
    ]);
    expect(
      ids(playbookTabWorkflows(library, "favorites", { ...noFilter, category: "ops" })),
    ).toEqual(["OPS-001"]);
    expect(ids(playbookTabWorkflows(library, "recent", { ...noFilter, query: "backups" }))).toEqual(
      ["OPS-001"],
    );
  });
});

describe("groupExecutionsByPhase", () => {
  const suite = {
    phases: [
      {
        id: "discover",
        title: "Discover",
        workflowIds: [],
        execution: "parallel-allowed" as const,
        dependsOn: [],
      },
      {
        id: "verify",
        title: "Verify",
        workflowIds: [],
        execution: "sequential-by-default" as const,
        dependsOn: ["discover"],
      },
      {
        id: "empty",
        title: "Empty",
        workflowIds: [],
        execution: "sequential-by-default" as const,
        dependsOn: [],
      },
    ],
  };

  it("follows the suite's phase order and leaves empty phases out", () => {
    const groups = groupExecutionsByPhase(
      [execution("a", "verify"), execution("b", "discover"), execution("c", "verify")],
      suite,
    );
    expect(groups.map((group) => [group.id, group.title])).toEqual([
      ["discover", "Discover"],
      ["verify", "Verify"],
    ]);
    expect(groups[1]!.executions.map((entry) => entry.executionId)).toEqual(["a", "c"]);
  });

  it("puts phases the suite no longer names next, then runs without a phase", () => {
    const groups = groupExecutionsByPhase(
      [execution("a", null), execution("b", "removed"), execution("c", "discover")],
      suite,
    );
    expect(groups.map((group) => [group.id, group.title])).toEqual([
      ["discover", "Discover"],
      ["removed", null],
      [null, null],
    ]);
  });

  it("groups by phase id alone when the suite is unknown", () => {
    const groups = groupExecutionsByPhase([execution("a", "x"), execution("b", "y")], null);
    expect(groups.map((group) => group.id)).toEqual(["x", "y"]);
  });
});

describe("assessment actions", () => {
  it("cancels running or blocked assessments and continues only blocked ones", () => {
    const statuses = ["running", "blocked", "completed", "cancelled", "expired"] as const;
    expect(
      statuses.map((status) => [canCancelAssessment(status), canContinueAssessment(status)]),
    ).toEqual([
      [true, false],
      [true, true],
      [false, false],
      [false, false],
      [false, false],
    ]);
  });
});

describe("servesPlaybook", () => {
  it("needs the server's descriptor to say so", () => {
    const config = (capabilities: { readonly engineeringPlaybook?: boolean }) => ({
      environment: { capabilities },
    });
    expect(servesPlaybook(config({ engineeringPlaybook: true }))).toBe(true);
    expect(servesPlaybook(config({ engineeringPlaybook: false }))).toBe(false);
    expect(servesPlaybook(config({}))).toBe(false);
    expect(servesPlaybook(null)).toBe(false);
  });
});
