import type {
  PlaybookAssessmentStatus,
  PlaybookExecutionStatus,
  PlaybookFindingSeverity,
  PlaybookFindingsState,
  PlaybookWorkflow,
  PlaybookWorkflowStatus,
} from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react";

import { Badge } from "../ui/badge";

type BadgeVariant = "default" | "error" | "info" | "outline" | "secondary" | "success" | "warning";

const STATUS: Record<PlaybookWorkflowStatus, { label: string | Msg; variant: BadgeVariant }> = {
  draft: { label: msg({ context: "playbook workflow status" })`Draft`, variant: "warning" },
  "draft-review": {
    label: msg({ context: "playbook workflow status" })`In review`,
    variant: "warning",
  },
  approved: { label: msg({ context: "playbook workflow status" })`Approved`, variant: "success" },
  rejected: { label: msg({ context: "playbook workflow status" })`Rejected`, variant: "error" },
  deprecated: { label: msg({ context: "playbook workflow status" })`Retired`, variant: "outline" },
};

/** The statuses people filter by, in the order the filter lists them. */
export const PLAYBOOK_STATUS_ORDER: ReadonlyArray<PlaybookWorkflowStatus> = [
  "approved",
  "draft-review",
  "draft",
  "rejected",
  "deprecated",
];

export function PlaybookStatusBadge({ status }: { readonly status: PlaybookWorkflowStatus }) {
  const m = useMessages();
  return (
    <Badge size="sm" variant={STATUS[status].variant}>
      {m(STATUS[status].label)}
    </Badge>
  );
}

export function usePlaybookStatusLabel() {
  const m = useMessages();
  return (status: PlaybookWorkflowStatus) => m(STATUS[status].label);
}

export function PlaybookKindBadge({ kind }: { readonly kind: PlaybookWorkflow["kind"] }) {
  const gt = useGT();
  if (kind !== "suite") return null;
  return (
    <Badge size="sm" variant="info">
      {gt({ context: "playbook item kind, a coordinated set of workflows" })`Suite`}
    </Badge>
  );
}

export function PlaybookModeBadge({ mode }: { readonly mode: PlaybookWorkflow["mode"] }) {
  const gt = useGT();
  return (
    <Badge size="sm" variant="outline">
      {mode === "read-only" ? gt`Read-only` : gt`Read-write`}
    </Badge>
  );
}

const SEVERITY: Record<PlaybookFindingSeverity, { label: string | Msg; variant: BadgeVariant }> = {
  critical: { label: msg({ context: "finding severity" })`Critical`, variant: "error" },
  high: { label: msg({ context: "finding severity" })`High`, variant: "error" },
  medium: { label: msg({ context: "finding severity" })`Medium`, variant: "warning" },
  low: { label: msg({ context: "finding severity" })`Low`, variant: "info" },
  info: { label: msg({ context: "finding severity" })`Info`, variant: "secondary" },
};

export const PLAYBOOK_SEVERITIES: ReadonlyArray<PlaybookFindingSeverity> = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
];

export function PlaybookSeverityBadge({
  severity,
}: {
  readonly severity: PlaybookFindingSeverity;
}) {
  const m = useMessages();
  return (
    <Badge size="sm" variant={SEVERITY[severity].variant}>
      {m(SEVERITY[severity].label)}
    </Badge>
  );
}

export function usePlaybookSeverityLabel() {
  const m = useMessages();
  return (severity: PlaybookFindingSeverity) => m(SEVERITY[severity].label);
}

const EXECUTION: Record<PlaybookExecutionStatus, { label: string | Msg; variant: BadgeVariant }> = {
  inserted: { label: msg({ context: "playbook run status" })`In composer`, variant: "outline" },
  queued: { label: msg({ context: "playbook run status" })`Queued`, variant: "secondary" },
  running: { label: msg({ context: "playbook run status" })`Running`, variant: "info" },
  completed: { label: msg({ context: "playbook run status" })`Completed`, variant: "success" },
  failed: { label: msg({ context: "playbook run status" })`Failed`, variant: "error" },
  cancelled: { label: msg({ context: "playbook run status" })`Cancelled`, variant: "outline" },
  unknown: { label: msg({ context: "playbook run status" })`Thread gone`, variant: "outline" },
};

export function PlaybookExecutionBadge({ status }: { readonly status: PlaybookExecutionStatus }) {
  const m = useMessages();
  return (
    <Badge size="sm" variant={EXECUTION[status].variant}>
      {m(EXECUTION[status].label)}
    </Badge>
  );
}

const ASSESSMENT: Record<PlaybookAssessmentStatus, { label: string | Msg; variant: BadgeVariant }> =
  {
    running: { label: msg({ context: "assessment status" })`Running`, variant: "info" },
    blocked: { label: msg({ context: "assessment status" })`Blocked`, variant: "warning" },
    completed: { label: msg({ context: "assessment status" })`Completed`, variant: "success" },
    cancelled: { label: msg({ context: "assessment status" })`Cancelled`, variant: "outline" },
    expired: { label: msg({ context: "assessment status" })`Expired`, variant: "outline" },
  };

export function PlaybookAssessmentBadge({ status }: { readonly status: PlaybookAssessmentStatus }) {
  const m = useMessages();
  return (
    <Badge size="sm" variant={ASSESSMENT[status].variant}>
      {m(ASSESSMENT[status].label)}
    </Badge>
  );
}

const FINDINGS_STATE: Record<
  PlaybookFindingsState,
  { label: string | Msg; variant: BadgeVariant }
> = {
  pending: { label: msg({ context: "findings state" })`Waiting for reply`, variant: "secondary" },
  none: { label: msg({ context: "findings state" })`No findings block`, variant: "outline" },
  parsed: { label: msg({ context: "findings state" })`Findings read`, variant: "success" },
  invalid: { label: msg({ context: "findings state" })`Unreadable`, variant: "warning" },
};

export function PlaybookFindingsStateBadge({ state }: { readonly state: PlaybookFindingsState }) {
  const m = useMessages();
  return (
    <Badge size="sm" variant={FINDINGS_STATE[state].variant}>
      {m(FINDINGS_STATE[state].label)}
    </Badge>
  );
}
