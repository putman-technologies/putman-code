import type { PlaybookExecutionStatus, PlaybookSuitePhase } from "@t3tools/contracts";

/** What an execution row stores; a launched run's live status comes from its thread. */
export type StoredExecutionStatus =
  | "inserted"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * A run's status as the history shows it. `threadState` is null when the row names no thread,
 * `missing` when the thread was never created (a composer draft not sent yet) or is gone.
 */
export function executionStatus(input: {
  readonly stored: StoredExecutionStatus;
  readonly threadState: "live" | "missing" | "deleted" | null;
  readonly runStatus: string | null;
}): PlaybookExecutionStatus {
  const { stored, threadState, runStatus } = input;
  if (stored === "queued" || threadState === null) return stored;
  if (threadState === "deleted") return "unknown";
  if (threadState === "missing") return stored === "inserted" ? "inserted" : "unknown";
  if (runStatus === null) return stored;
  switch (runStatus) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "cancelled";
    default:
      return "running";
  }
}

const finished = (status: PlaybookExecutionStatus) =>
  status === "completed" || status === "failed" || status === "cancelled" || status === "unknown";
const succeeded = (status: PlaybookExecutionStatus) => status === "completed";

export interface AssessmentRun {
  readonly executionId: string;
  readonly phaseId: string;
  readonly status: PlaybookExecutionStatus;
}

export interface AssessmentStep {
  /** Queued runs to start now, in plan order. */
  readonly launch: ReadonlyArray<string>;
  /** `blocked`: nothing runs and the next phase waits on one that had a failure. */
  readonly state: "running" | "blocked" | "done";
}

/**
 * Phases start once every phase they depend on has finished, and with a failure among those only
 * after a person chose to go on. At most `concurrency` runs are under way at once.
 */
export function nextAssessmentStep(input: {
  readonly phases: ReadonlyArray<Pick<PlaybookSuitePhase, "id" | "dependsOn">>;
  readonly runs: ReadonlyArray<AssessmentRun>;
  readonly concurrency: number;
  readonly proceedPastFailures: boolean;
}): AssessmentStep {
  const runsOf = (phaseId: string) => input.runs.filter((run) => run.phaseId === phaseId);
  const phaseFinished = (phaseId: string) => runsOf(phaseId).every((run) => finished(run.status));
  const phaseClean = (phaseId: string) => runsOf(phaseId).every((run) => succeeded(run.status));
  const running = input.runs.filter((run) => run.status === "running").length;
  let slots = Math.max(0, input.concurrency - running);
  const launch: Array<string> = [];
  let waitingOnFailure = false;
  for (const phase of input.phases) {
    const dependenciesFinished = phase.dependsOn.every(phaseFinished);
    if (!dependenciesFinished) continue;
    if (!input.proceedPastFailures && !phase.dependsOn.every(phaseClean)) {
      if (runsOf(phase.id).some((run) => run.status === "queued")) waitingOnFailure = true;
      continue;
    }
    for (const run of runsOf(phase.id)) {
      if (slots === 0) break;
      if (run.status !== "queued") continue;
      launch.push(run.executionId);
      slots -= 1;
    }
  }
  if (input.runs.every((run) => finished(run.status))) return { launch: [], state: "done" };
  if (launch.length === 0 && running === 0 && waitingOnFailure) return { launch, state: "blocked" };
  return { launch, state: "running" };
}
