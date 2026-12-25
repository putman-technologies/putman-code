import * as Schema from "effect/Schema";

import { AuthSessionId, NonNegativeInt, ProjectId, ThreadId } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

/**
 * The Engineering Playbook is a library of reviewed prompts kept in a private GitHub repository.
 * The server reads it with its own GitHub credential and enforces who may see it; clients only
 * ever receive what the calling session is allowed to read.
 */
export const PLAYBOOK_LIMITS = {
  catalogBytes: 1_048_576,
  promptBytes: 65_536,
  totalPromptBytes: 8_388_608,
  treeEntries: 5_000,
  workflows: 500,
  categories: 50,
  suitePhases: 20,
  workflowsPerAssessment: 25,
  parameters: 20,
  parameterKeyChars: 64,
  parameterValueChars: 2_000,
  maxConcurrency: 5,
  allowedSessions: 200,
  findingsPerExecution: 200,
  findingFieldChars: 4_000,
  noteChars: 2_000,
} as const;

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const Label = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));

export const PlaybookWorkflowId = Schema.String.check(
  Schema.isPattern(/^[A-Z0-9](?:[A-Z0-9-]{0,62}[A-Z0-9])?$/),
);
export type PlaybookWorkflowId = typeof PlaybookWorkflowId.Type;

export const PlaybookSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/),
);
export type PlaybookSlug = typeof PlaybookSlug.Type;

export const PlaybookSemver = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/),
);

/** One folder below `prompts/`, then a lowercase Markdown file: no dots, so no `..` or hidden files. */
export const PLAYBOOK_PROMPT_PATH_PATTERN =
  /^prompts\/[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,127}\.md$/;

export const PLAYBOOK_REPOSITORY_PATTERN =
  /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/;
const PLAYBOOK_REF_PATTERN = /^(?!.*\.\.)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/;
const PLAYBOOK_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;

export const PlaybookWorkflowStatus = Schema.Literals([
  "draft",
  "draft-review",
  "approved",
  "rejected",
  "deprecated",
]);
export type PlaybookWorkflowStatus = typeof PlaybookWorkflowStatus.Type;

export const PlaybookWorkflowMode = Schema.Literals(["read-only", "read-write"]);
export type PlaybookWorkflowMode = typeof PlaybookWorkflowMode.Type;

export const PlaybookSuitePhaseExecution = Schema.Literals([
  "sequential-by-default",
  "parallel-allowed",
]);
export type PlaybookSuitePhaseExecution = typeof PlaybookSuitePhaseExecution.Type;

export const PlaybookSuitePhase = Schema.Struct({
  id: PlaybookSlug,
  title: Schema.String,
  workflowIds: Schema.Array(PlaybookWorkflowId),
  execution: PlaybookSuitePhaseExecution,
  /** Earlier phases that must finish first. */
  dependsOn: Schema.Array(PlaybookSlug),
});
export type PlaybookSuitePhase = typeof PlaybookSuitePhase.Type;

/** A coordinated audit: ordered phases of individual workflows and how to report on them. */
export const PlaybookSuite = Schema.Struct({
  defaultConcurrency: Schema.Int,
  phases: Schema.Array(PlaybookSuitePhase),
  synthesis: Schema.String,
});
export type PlaybookSuite = typeof PlaybookSuite.Type;

export const PlaybookWorkflowKind = Schema.Literals(["workflow", "suite"]);
export type PlaybookWorkflowKind = typeof PlaybookWorkflowKind.Type;

export const PlaybookWorkflow = Schema.Struct({
  id: PlaybookWorkflowId,
  kind: PlaybookWorkflowKind,
  title: Schema.String,
  category: PlaybookSlug,
  version: Schema.String,
  status: PlaybookWorkflowStatus,
  mode: PlaybookWorkflowMode,
  description: Schema.String,
  path: Schema.String,
  replacedBy: Schema.NullOr(PlaybookWorkflowId),
  /** Set when `kind` is `suite`. */
  suite: Schema.NullOr(PlaybookSuite),
});
export type PlaybookWorkflow = typeof PlaybookWorkflow.Type;

export const PlaybookCategory = Schema.Struct({
  id: PlaybookSlug,
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  count: NonNegativeInt,
});
export type PlaybookCategory = typeof PlaybookCategory.Type;

/** The commit every workflow and prompt in a snapshot was read from. */
export const PlaybookRevision = Schema.Struct({
  host: Schema.String,
  repository: Schema.String,
  ref: Schema.String,
  commit: Schema.String,
  catalogName: Schema.String,
  catalogVersion: Schema.String,
  syncedAt: Schema.String,
});
export type PlaybookRevision = typeof PlaybookRevision.Type;

export const PlaybookSyncErrorCode = Schema.Literals([
  "not-configured",
  "unsupported-host",
  "not-found",
  "unauthorized",
  "rate-limited",
  "invalid-catalog",
  "too-large",
  "network",
  "failed",
]);
export type PlaybookSyncErrorCode = typeof PlaybookSyncErrorCode.Type;

export const PlaybookSyncFailure = Schema.Struct({
  code: PlaybookSyncErrorCode,
  /** Written by the server from fixed text and catalog field names; never a token or prompt. */
  message: Schema.String,
  at: Schema.String,
});
export type PlaybookSyncFailure = typeof PlaybookSyncFailure.Type;

export const PlaybookSyncState = Schema.Struct({
  running: Schema.Boolean,
  lastAttemptAt: Schema.NullOr(Schema.String),
  lastSuccessAt: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(PlaybookSyncFailure),
});
export type PlaybookSyncState = typeof PlaybookSyncState.Type;

/** What the calling session may do. The server checks the same rules on every request. */
export const PlaybookAccess = Schema.Struct({
  admin: Schema.Boolean,
  canRun: Schema.Boolean,
  canRunDrafts: Schema.Boolean,
  canPropose: Schema.Boolean,
});
export type PlaybookAccess = typeof PlaybookAccess.Type;

export const PlaybookRecentUse = Schema.Struct({
  workflowId: PlaybookWorkflowId,
  usedAt: Schema.String,
});
export type PlaybookRecentUse = typeof PlaybookRecentUse.Type;

/**
 * `unavailable` covers both "no library here" and "not for you", so a session without access
 * cannot tell whether one is configured.
 */
export const PlaybookLibrary = Schema.Union([
  Schema.Struct({ state: Schema.Literal("unavailable") }),
  Schema.Struct({ state: Schema.Literal("not-configured"), access: PlaybookAccess }),
  Schema.Struct({
    state: Schema.Literal("ready"),
    access: PlaybookAccess,
    /** Null until the first successful sync. */
    revision: Schema.NullOr(PlaybookRevision),
    sync: PlaybookSyncState,
    workflows: Schema.Array(PlaybookWorkflow),
    categories: Schema.Array(PlaybookCategory),
    favorites: Schema.Array(PlaybookWorkflowId),
    recent: Schema.Array(PlaybookRecentUse),
  }),
]);
export type PlaybookLibrary = typeof PlaybookLibrary.Type;

export const PlaybookWorkflowInput = Schema.Struct({ workflowId: PlaybookWorkflowId });

export const PlaybookWorkflowDetail = Schema.Struct({
  workflow: PlaybookWorkflow,
  revision: PlaybookRevision,
  /** The whole file, shown as plain text. */
  markdown: Schema.String,
  /** The part meant to be sent: the file's "Copyable prompt" section, else the whole file. */
  prompt: Schema.String,
});
export type PlaybookWorkflowDetail = typeof PlaybookWorkflowDetail.Type;

export const PlaybookSetFavoriteInput = Schema.Struct({
  workflowId: PlaybookWorkflowId,
  favorite: Schema.Boolean,
});

export const PlaybookExecutionStatus = Schema.Literals([
  /** Put in a composer; nothing has been sent yet. */
  "inserted",
  /** Waiting for a slot in its assessment. */
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  /** Its thread is gone. */
  "unknown",
]);
export type PlaybookExecutionStatus = typeof PlaybookExecutionStatus.Type;

export const PlaybookExecution = Schema.Struct({
  executionId: Schema.String,
  workflowId: PlaybookWorkflowId,
  workflowTitle: Schema.String,
  workflowVersion: Schema.String,
  commit: Schema.String,
  projectId: ProjectId,
  threadId: Schema.NullOr(ThreadId),
  assessmentId: Schema.NullOr(Schema.String),
  /** The suite phase an assessment run belongs to. */
  phaseId: Schema.NullOr(Schema.String),
  status: PlaybookExecutionStatus,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  /** False only in an administrator's view of everyone's runs. */
  mine: Schema.Boolean,
});
export type PlaybookExecution = typeof PlaybookExecution.Type;

export const PlaybookRecordInsertInput = Schema.Struct({
  workflowId: PlaybookWorkflowId,
  /** The revision the prompt was read from; refused when the library has moved on since. */
  commit: Schema.String.check(Schema.isMaxLength(64)),
  projectId: ProjectId,
  /** The thread whose composer holds the prompt, when it already has one. */
  threadId: Schema.NullOr(ThreadId),
});
export const PlaybookRecordInsertResult = Schema.Struct({ executionId: Schema.String });

export const PlaybookHistoryScope = Schema.Literals(["mine", "all"]);
export type PlaybookHistoryScope = typeof PlaybookHistoryScope.Type;

export const PlaybookHistoryInput = Schema.Struct({
  scope: PlaybookHistoryScope,
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
  /** `createdAt` of the last row already shown. */
  before: Schema.optional(Text(64)),
});
export const PlaybookHistoryResult = Schema.Struct({
  executions: Schema.Array(PlaybookExecution),
  hasMore: Schema.Boolean,
});
export type PlaybookHistoryResult = typeof PlaybookHistoryResult.Type;

export const PlaybookFindingSeverity = Schema.Literals([
  "critical",
  "high",
  "medium",
  "low",
  "info",
]);
export type PlaybookFindingSeverity = typeof PlaybookFindingSeverity.Type;
export const PlaybookFindingConfidence = Schema.Literals(["high", "medium", "low"]);
export type PlaybookFindingConfidence = typeof PlaybookFindingConfidence.Type;

/** One finding an agent reported, read from its reply as untrusted text. */
export const PlaybookFinding = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  severity: PlaybookFindingSeverity,
  confidence: PlaybookFindingConfidence,
  evidence: Schema.String,
  impact: Schema.String,
  recommendation: Schema.String,
  acceptanceTest: Schema.String,
});
export type PlaybookFinding = typeof PlaybookFinding.Type;

export const PlaybookFindingsState = Schema.Literals([
  /** The thread has not finished a reply yet. */
  "pending",
  /** The reply has no findings block. */
  "none",
  "parsed",
  /** A findings block is there but could not be read; `problem` says why. */
  "invalid",
]);
export type PlaybookFindingsState = typeof PlaybookFindingsState.Type;

export const PlaybookExecutionFindings = Schema.Struct({
  executionId: Schema.String,
  workflowId: PlaybookWorkflowId,
  workflowTitle: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  state: PlaybookFindingsState,
  findings: Schema.Array(PlaybookFinding),
  problem: Schema.NullOr(Schema.String),
});
export type PlaybookExecutionFindings = typeof PlaybookExecutionFindings.Type;

export const PlaybookFindingsInput = Schema.Struct({ executionId: Text(64) });

export const PlaybookAssessmentStatus = Schema.Literals([
  "running",
  /** A run failed in a phase later phases depend on; waits for a person to continue or stop. */
  "blocked",
  "completed",
  "cancelled",
  /** Stopped queuing runs because its approved time ran out. */
  "expired",
]);
export type PlaybookAssessmentStatus = typeof PlaybookAssessmentStatus.Type;

export const PlaybookParameterValues = Schema.Record(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(PLAYBOOK_LIMITS.parameterKeyChars)),
  Text(PLAYBOOK_LIMITS.parameterValueChars),
);
export type PlaybookParameterValues = typeof PlaybookParameterValues.Type;

export const PlaybookAssessmentSource = Schema.Union([
  /** A suite from the catalog, run phase by phase. */
  Schema.Struct({ kind: Schema.Literal("suite"), suiteId: PlaybookWorkflowId }),
  /** Workflows a person picked, run as one phase. */
  Schema.Struct({
    kind: Schema.Literal("selection"),
    workflowIds: Schema.Array(PlaybookWorkflowId).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(PLAYBOOK_LIMITS.workflowsPerAssessment),
    ),
  }),
]);
export type PlaybookAssessmentSource = typeof PlaybookAssessmentSource.Type;

/** Everything a person approved before an assessment starts. Nothing in the catalog widens it. */
export const PlaybookAssessmentStartInput = Schema.Struct({
  projectId: ProjectId,
  source: PlaybookAssessmentSource,
  parameters: PlaybookParameterValues,
  concurrency: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: PLAYBOOK_LIMITS.maxConcurrency }),
  ),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  /** Stop queuing runs after this long; null for no limit. */
  maxDurationMinutes: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 1_440 })),
  ),
  /** The person acknowledged running workflows still in review. Required when any are. */
  acknowledgeDrafts: Schema.Boolean,
  /** The revision the person reviewed; refused when the library has moved on since. */
  commit: Schema.String.check(Schema.isMaxLength(64)),
});
export type PlaybookAssessmentStartInput = typeof PlaybookAssessmentStartInput.Type;

export const PlaybookAssessmentSummary = Schema.Struct({
  assessmentId: Schema.String,
  title: Schema.String,
  /** The suite it runs; null for a picked selection. */
  suiteId: Schema.NullOr(PlaybookWorkflowId),
  commit: Schema.String,
  projectId: ProjectId,
  status: PlaybookAssessmentStatus,
  concurrency: Schema.Int,
  runtimeMode: RuntimeMode,
  deadlineAt: Schema.NullOr(Schema.String),
  total: NonNegativeInt,
  queued: NonNegativeInt,
  running: NonNegativeInt,
  completed: NonNegativeInt,
  failed: NonNegativeInt,
  cancelled: NonNegativeInt,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  mine: Schema.Boolean,
});
export type PlaybookAssessmentSummary = typeof PlaybookAssessmentSummary.Type;

export const PlaybookAssessmentsInput = Schema.Struct({
  scope: PlaybookHistoryScope,
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});
export const PlaybookAssessmentsResult = Schema.Struct({
  assessments: Schema.Array(PlaybookAssessmentSummary),
});
export type PlaybookAssessmentsResult = typeof PlaybookAssessmentsResult.Type;

export const PlaybookAssessmentInput = Schema.Struct({ assessmentId: Text(64) });

/** Every run of the assessment and the findings their replies hold, in one report. */
export const PlaybookAssessmentDetail = Schema.Struct({
  assessment: PlaybookAssessmentSummary,
  executions: Schema.Array(PlaybookExecution),
  reports: Schema.Array(PlaybookExecutionFindings),
});
export type PlaybookAssessmentDetail = typeof PlaybookAssessmentDetail.Type;

export const PlaybookAccessPolicy = Schema.Literals([
  /** Every session that can read threads here. */
  "everyone",
  /** Administrators and the sessions in `allowedSessionIds`. */
  "selected",
  "admins",
]);
export type PlaybookAccessPolicy = typeof PlaybookAccessPolicy.Type;

export const PlaybookConfig = Schema.Struct({
  /** `owner/name`; null turns the library off. */
  repository: Schema.NullOr(Schema.String.check(Schema.isPattern(PLAYBOOK_REPOSITORY_PATTERN))),
  host: Schema.String.check(Schema.isPattern(PLAYBOOK_HOST_PATTERN)),
  /** The branch or tag to follow. Each sync pins the commit it found there. */
  ref: Schema.String.check(Schema.isPattern(PLAYBOOK_REF_PATTERN)),
  accessPolicy: PlaybookAccessPolicy,
  allowedSessionIds: Schema.Array(AuthSessionId).check(
    Schema.isMaxLength(PLAYBOOK_LIMITS.allowedSessions),
  ),
  /** Lets people who are not administrators run workflows still in review. */
  allowDraftRuns: Schema.Boolean,
});
export type PlaybookConfig = typeof PlaybookConfig.Type;

export const DEFAULT_PLAYBOOK_CONFIG: PlaybookConfig = {
  repository: null,
  host: "github.com",
  ref: "main",
  accessPolicy: "admins",
  allowedSessionIds: [],
  allowDraftRuns: false,
};

export const PlaybookSyncLogEntry = Schema.Struct({
  at: Schema.String,
  outcome: Schema.Literals(["updated", "unchanged", "failed"]),
  commit: Schema.NullOr(Schema.String),
  code: Schema.NullOr(PlaybookSyncErrorCode),
  message: Schema.NullOr(Schema.String),
});
export type PlaybookSyncLogEntry = typeof PlaybookSyncLogEntry.Type;

export const PlaybookUsageRow = Schema.Struct({
  workflowId: PlaybookWorkflowId,
  workflowTitle: Schema.String,
  total: NonNegativeInt,
  last30Days: NonNegativeInt,
  people: NonNegativeInt,
  completed: NonNegativeInt,
  failed: NonNegativeInt,
  lastUsedAt: Schema.NullOr(Schema.String),
});
export type PlaybookUsageRow = typeof PlaybookUsageRow.Type;

export const PlaybookAdminOverview = Schema.Struct({
  config: PlaybookConfig,
  sync: PlaybookSyncState,
  revision: Schema.NullOr(PlaybookRevision),
  /** Catalog problems that did not stop the sync, such as a prompt whose version disagrees. */
  warnings: Schema.Array(Schema.String),
  syncLog: Schema.Array(PlaybookSyncLogEntry),
  usage: Schema.Array(PlaybookUsageRow),
});
export type PlaybookAdminOverview = typeof PlaybookAdminOverview.Type;

export const PlaybookVersionBump = Schema.Literals(["none", "patch", "minor", "major"]);
export type PlaybookVersionBump = typeof PlaybookVersionBump.Type;

const ProposalNote = Label(PLAYBOOK_LIMITS.noteChars);
const PromptBody = Label(PLAYBOOK_LIMITS.promptBytes);

/** A change to the library, opened as a pull request for review. Nothing changes until it merges. */
export const PlaybookProposeChangeInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("update"),
    workflowId: PlaybookWorkflowId,
    status: Schema.optional(PlaybookWorkflowStatus),
    replacedBy: Schema.optional(PlaybookWorkflowId),
    title: Schema.optional(Label(200)),
    description: Schema.optional(Label(2_000)),
    category: Schema.optional(PlaybookSlug),
    body: Schema.optional(PromptBody),
    bump: PlaybookVersionBump,
    note: ProposalNote,
  }),
  Schema.Struct({
    kind: Schema.Literal("create"),
    workflowId: PlaybookWorkflowId,
    title: Label(200),
    description: Label(2_000),
    category: PlaybookSlug,
    mode: PlaybookWorkflowMode,
    body: PromptBody,
    note: ProposalNote,
  }),
  Schema.Struct({
    kind: Schema.Literal("category"),
    categoryId: PlaybookSlug,
    title: Label(120),
    description: Schema.optional(Text(1_000)),
    note: ProposalNote,
  }),
]);
export type PlaybookProposeChangeInput = typeof PlaybookProposeChangeInput.Type;

export const PlaybookProposalResult = Schema.Struct({
  url: Schema.String,
  number: Schema.Int,
  branch: Schema.String,
});
export type PlaybookProposalResult = typeof PlaybookProposalResult.Type;

export const PlaybookErrorReason = Schema.Literals([
  "unavailable",
  "forbidden",
  "not-found",
  "not-synced",
  "stale-revision",
  "draft-not-allowed",
  "retired",
  "invalid-input",
  "sync-failed",
  "proposal-failed",
  "launch-failed",
]);
export type PlaybookErrorReason = typeof PlaybookErrorReason.Type;

export class PlaybookError extends Schema.TaggedError<PlaybookError>()("PlaybookError", {
  reason: PlaybookErrorReason,
  /** Fixed server text, safe to show. */
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
