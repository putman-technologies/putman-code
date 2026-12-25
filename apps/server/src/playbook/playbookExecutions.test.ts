import { describe, expect, it } from "@effect/vitest";

import { executionStatus, nextAssessmentStep, type AssessmentRun } from "./playbookExecutions.ts";

describe("executionStatus", () => {
  it.each([
    [{ stored: "inserted", threadState: null, runStatus: null }, "inserted"],
    [{ stored: "inserted", threadState: "missing", runStatus: null }, "inserted"],
    [{ stored: "inserted", threadState: "live", runStatus: null }, "inserted"],
    [{ stored: "inserted", threadState: "live", runStatus: "waiting" }, "running"],
    [{ stored: "inserted", threadState: "live", runStatus: "completed" }, "completed"],
    [{ stored: "running", threadState: "live", runStatus: "failed" }, "failed"],
    [{ stored: "running", threadState: "live", runStatus: "interrupted" }, "cancelled"],
    [{ stored: "running", threadState: "live", runStatus: "rolled_back" }, "cancelled"],
    [{ stored: "running", threadState: "deleted", runStatus: "completed" }, "unknown"],
    [{ stored: "running", threadState: "missing", runStatus: null }, "unknown"],
    [{ stored: "queued", threadState: null, runStatus: null }, "queued"],
    [{ stored: "failed", threadState: null, runStatus: null }, "failed"],
  ] as const)("%o → %s", (input, expected) => {
    expect(executionStatus(input)).toBe(expected);
  });
});

const phases = [
  { id: "map", dependsOn: [] },
  { id: "review", dependsOn: ["map"] },
  { id: "report", dependsOn: ["review"] },
];
const run = (executionId: string, phaseId: string, status: AssessmentRun["status"]) => ({
  executionId,
  phaseId,
  status,
});
const step = (runs: ReadonlyArray<AssessmentRun>, concurrency = 1, proceedPastFailures = false) =>
  nextAssessmentStep({ phases, runs, concurrency, proceedPastFailures });

describe("nextAssessmentStep", () => {
  it("starts only the first phase, within the concurrency limit", () => {
    const runs = [
      run("a", "map", "queued"),
      run("b", "map", "queued"),
      run("c", "review", "queued"),
    ];
    expect(step(runs)).toEqual({ launch: ["a"], state: "running" });
    expect(step(runs, 3)).toEqual({ launch: ["a", "b"], state: "running" });
  });

  it("counts runs under way against the limit", () => {
    expect(step([run("a", "map", "running"), run("b", "map", "queued")], 1)).toEqual({
      launch: [],
      state: "running",
    });
  });

  it("moves to a phase once everything it depends on finished cleanly", () => {
    expect(
      step(
        [run("a", "map", "completed"), run("c", "review", "queued"), run("d", "report", "queued")],
        2,
      ),
    ).toEqual({ launch: ["c"], state: "running" });
  });

  it("waits for a person after a failure in a phase others depend on", () => {
    const runs = [run("a", "map", "failed"), run("c", "review", "queued")];
    expect(step(runs)).toEqual({ launch: [], state: "blocked" });
    expect(step(runs, 1, true)).toEqual({ launch: ["c"], state: "running" });
  });

  it("does not block while other runs are still going", () => {
    expect(
      step([run("a", "map", "failed"), run("b", "map", "running"), run("c", "review", "queued")]),
    ).toEqual({ launch: [], state: "running" });
  });

  it("is done when every run finished, whatever the outcome", () => {
    expect(
      step([
        run("a", "map", "completed"),
        run("b", "map", "unknown"),
        run("c", "review", "cancelled"),
      ]),
    ).toEqual({ launch: [], state: "done" });
  });
});
