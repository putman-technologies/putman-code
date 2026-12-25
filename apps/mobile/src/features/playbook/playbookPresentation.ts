import type {
  PlaybookAssessmentStatus,
  PlaybookExecution,
  PlaybookExecutionStatus,
  PlaybookFindingConfidence,
  PlaybookFindingSeverity,
  PlaybookLibrary,
  PlaybookSuite,
  PlaybookWorkflow,
  PlaybookWorkflowStatus,
} from "@t3tools/contracts";
import { PLAYBOOK_DEFAULT_STATUSES, filterPlaybookWorkflows } from "@t3tools/shared/playbook";
import { msg, type Msg } from "gt-react-native";

import type { StatusTone } from "../../components/StatusPill";
import { m, type MessageResolver } from "../../i18n/messages";
import { compareTimestamps } from "../../lib/time";

/**
 * Whether a server's descriptor says it serves the Engineering Playbook. Older servers leave the
 * flag out; a server not heard from yet has no descriptor.
 */
export function servesPlaybook(
  serverConfig:
    | {
        readonly environment: { readonly capabilities: { readonly engineeringPlaybook?: boolean } };
      }
    | null
    | undefined,
): boolean {
  return serverConfig?.environment.capabilities.engineeringPlaybook === true;
}

export type ReadyPlaybookLibrary = Extract<PlaybookLibrary, { readonly state: "ready" }>;

export type PlaybookTab = "library" | "favorites" | "recent" | "history" | "assessments";
export type PlaybookWorkflowTab = Extract<PlaybookTab, "library" | "favorites" | "recent">;

export interface PlaybookListFilter {
  readonly query: string;
  readonly category: string | null;
  /** Library only: also list rejected and retired workflows. */
  readonly showRetired: boolean;
}

/**
 * The workflows a tab lists. Library follows the catalog and hides retired workflows unless asked.
 * Favorites and Recent keep retired ones, so a person can see why one no longer runs; Recent
 * lists each workflow once, most recently used first.
 */
export function playbookTabWorkflows(
  library: Pick<ReadyPlaybookLibrary, "workflows" | "favorites" | "recent">,
  tab: PlaybookWorkflowTab,
  filter: PlaybookListFilter,
): ReadonlyArray<PlaybookWorkflow> {
  const matching = filterPlaybookWorkflows(library.workflows, {
    query: filter.query,
    category: filter.category,
    statuses: tab === "library" && !filter.showRetired ? PLAYBOOK_DEFAULT_STATUSES : null,
  });
  if (tab === "library") return matching;
  if (tab === "favorites") {
    const favorites = new Set(library.favorites);
    return matching.filter((workflow) => favorites.has(workflow.id));
  }
  const byId = new Map(matching.map((workflow) => [workflow.id, workflow]));
  const seen = new Set<string>();
  return [...library.recent]
    .sort((left, right) => compareTimestamps(right.usedAt, left.usedAt))
    .flatMap((use) => {
      const workflow = byId.get(use.workflowId);
      if (workflow === undefined || seen.has(workflow.id)) return [];
      seen.add(workflow.id);
      return [workflow];
    });
}

export interface PlaybookPhaseGroup {
  /** The suite phase id; null for runs that belong to no phase. */
  readonly id: string | null;
  /** The phase's title from the suite, when the library still has it. */
  readonly title: string | null;
  readonly executions: ReadonlyArray<PlaybookExecution>;
}

/**
 * An assessment's runs by suite phase, in the suite's order. Phases the suite no longer names
 * follow in the order their runs appear, then runs without a phase. Empty phases are left out.
 */
export function groupExecutionsByPhase(
  executions: ReadonlyArray<PlaybookExecution>,
  suite: Pick<PlaybookSuite, "phases"> | null,
): ReadonlyArray<PlaybookPhaseGroup> {
  const byPhase = new Map<string | null, PlaybookExecution[]>();
  for (const execution of executions) {
    const group = byPhase.get(execution.phaseId);
    if (group) group.push(execution);
    else byPhase.set(execution.phaseId, [execution]);
  }
  const groups: PlaybookPhaseGroup[] = [];
  for (const phase of suite?.phases ?? []) {
    const phaseExecutions = byPhase.get(phase.id);
    if (phaseExecutions === undefined) continue;
    groups.push({ id: phase.id, title: phase.title, executions: phaseExecutions });
    byPhase.delete(phase.id);
  }
  const unphased = byPhase.get(null);
  byPhase.delete(null);
  for (const [id, phaseExecutions] of byPhase) {
    groups.push({ id, title: null, executions: phaseExecutions });
  }
  if (unphased !== undefined) groups.push({ id: null, title: null, executions: unphased });
  return groups;
}

export function canCancelAssessment(status: PlaybookAssessmentStatus): boolean {
  return status === "running" || status === "blocked";
}

export function canContinueAssessment(status: PlaybookAssessmentStatus): boolean {
  return status === "blocked";
}

const SUCCESS = {
  pillClassName: "bg-adaptive-emerald-500-a12-a16",
  textClassName: "text-adaptive-emerald-700-300",
};
const WARNING = { pillClassName: "bg-warning", textClassName: "text-warning-foreground" };
const DANGER = { pillClassName: "bg-danger", textClassName: "text-danger-foreground" };
const ACTIVE = { pillClassName: "bg-update", textClassName: "text-update-foreground" };
const QUIET = { pillClassName: "bg-subtle", textClassName: "text-foreground-secondary" };

const tone = (
  label: string | Msg,
  colors: Omit<StatusTone, "label">,
  resolve: MessageResolver,
) => ({
  label: resolve(label),
  ...colors,
});

/** In review is spelled out: those workflows have not been approved by a maintainer yet. */
export function workflowStatusTone(
  status: PlaybookWorkflowStatus,
  resolve: MessageResolver = m,
): StatusTone {
  switch (status) {
    case "approved":
      return tone(msg({ context: "playbook workflow status" })`Approved`, SUCCESS, resolve);
    case "draft-review":
      return tone(msg({ context: "playbook workflow status" })`In review`, WARNING, resolve);
    case "draft":
      return tone(msg({ context: "playbook workflow status" })`Draft`, WARNING, resolve);
    case "rejected":
      return tone(msg({ context: "playbook workflow status" })`Rejected`, DANGER, resolve);
    case "deprecated":
      return tone(msg({ context: "playbook workflow status" })`Retired`, QUIET, resolve);
  }
}

export function executionStatusTone(
  status: PlaybookExecutionStatus,
  resolve: MessageResolver = m,
): StatusTone {
  switch (status) {
    case "inserted":
      return tone(
        msg({ context: "playbook run status, prompt not sent yet" })`In a draft`,
        QUIET,
        resolve,
      );
    case "queued":
      return tone(msg({ context: "playbook run status" })`Queued`, QUIET, resolve);
    case "running":
      return tone(msg({ context: "playbook run status" })`Running`, ACTIVE, resolve);
    case "completed":
      return tone(msg({ context: "playbook run status" })`Completed`, SUCCESS, resolve);
    case "failed":
      return tone(msg({ context: "playbook run status" })`Failed`, DANGER, resolve);
    case "cancelled":
      return tone(msg({ context: "playbook run status" })`Cancelled`, QUIET, resolve);
    case "unknown":
      return tone(
        msg({ context: "playbook run status, its thread was deleted" })`Thread gone`,
        QUIET,
        resolve,
      );
  }
}

export function assessmentStatusTone(
  status: PlaybookAssessmentStatus,
  resolve: MessageResolver = m,
): StatusTone {
  switch (status) {
    case "running":
      return tone(msg({ context: "playbook assessment status" })`Running`, ACTIVE, resolve);
    case "blocked":
      return tone(msg({ context: "playbook assessment status" })`Blocked`, WARNING, resolve);
    case "completed":
      return tone(msg({ context: "playbook assessment status" })`Completed`, SUCCESS, resolve);
    case "cancelled":
      return tone(msg({ context: "playbook assessment status" })`Cancelled`, QUIET, resolve);
    case "expired":
      return tone(
        msg({ context: "playbook assessment status, time limit reached" })`Timed out`,
        QUIET,
        resolve,
      );
  }
}

export function severityTone(
  severity: PlaybookFindingSeverity,
  resolve: MessageResolver = m,
): StatusTone {
  switch (severity) {
    case "critical":
      return tone(msg({ context: "finding severity" })`Critical`, DANGER, resolve);
    case "high":
      return tone(msg({ context: "finding severity" })`High`, DANGER, resolve);
    case "medium":
      return tone(msg({ context: "finding severity" })`Medium`, WARNING, resolve);
    case "low":
      return tone(msg({ context: "finding severity" })`Low`, QUIET, resolve);
    case "info":
      return tone(msg({ context: "finding severity" })`Info`, QUIET, resolve);
  }
}

export function confidenceLabel(
  confidence: PlaybookFindingConfidence,
  resolve: MessageResolver = m,
): string {
  switch (confidence) {
    case "high":
      return resolve(msg("High confidence"));
    case "medium":
      return resolve(msg("Medium confidence"));
    case "low":
      return resolve(msg("Low confidence"));
  }
}
