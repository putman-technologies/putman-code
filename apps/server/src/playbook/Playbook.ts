// The Engineering Playbook: a private prompt library read from its Git host with the server's own
// credential. Every method checks the caller's access here; clients only receive what the
// calling session may read, and nothing in the catalog widens what a run may do.
import {
  DEFAULT_PLAYBOOK_CONFIG,
  ModelSelection,
  PLAYBOOK_LIMITS,
  PlaybookConfig,
  PlaybookError,
  RuntimeMode,
  ThreadId,
  managedRuntimeModeDenial,
  type PlaybookAccess,
  type PlaybookAdminOverview,
  type PlaybookAssessmentDetail,
  type PlaybookAssessmentInput,
  type PlaybookAssessmentsInput,
  type PlaybookAssessmentsResult,
  type PlaybookAssessmentStartInput,
  type PlaybookAssessmentStatus,
  type PlaybookAssessmentSummary,
  type PlaybookExecution,
  type PlaybookExecutionFindings,
  type PlaybookFindingsInput,
  type PlaybookHistoryInput,
  type PlaybookHistoryResult,
  type PlaybookLibrary,
  type PlaybookProposalResult,
  type PlaybookProposeChangeInput,
  type PlaybookRecordInsertInput,
  type PlaybookRevision,
  type PlaybookSetFavoriteInput,
  type PlaybookSuitePhase,
  PlaybookSyncErrorCode,
  type PlaybookSyncLogEntry,
  type PlaybookSyncState,
  type PlaybookUsageRow,
  type PlaybookWorkflow,
  type PlaybookWorkflowDetail,
  type PlaybookWorkflowInput,
  type ProjectId,
  type RunId,
} from "@t3tools/contracts";
import {
  composePlaybookPrompt,
  extractCopyablePrompt,
  parsePlaybookFindings,
} from "@t3tools/shared/playbook";
import type {
  RepositoryContents,
  RepositoryContentsError,
  RepositoryTreeEntry,
} from "@t3tools/source-control-core/server/driver";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  playbookHostKind,
  isPlaybookAdmin,
  playbookAccess,
  playbookPrincipal,
  type PlaybookCaller,
} from "./playbookAccess.ts";
import {
  promptMetadataWarnings,
  suiteIsApproved,
  validatePlaybookCatalog,
  type PlaybookCatalog,
} from "./PlaybookCatalog.ts";
import {
  executionStatus,
  nextAssessmentStep,
  type StoredExecutionStatus,
} from "./playbookExecutions.ts";
import { PlaybookRuns, PlaybookSource, layerRuns, layerSource } from "./playbookPorts.ts";
import { planPlaybookProposal } from "./playbookProposals.ts";

const SYNC_LOG_KEEP = 100;
const BACKGROUND_SYNC_EVERY = Duration.hours(6);
const PROMPT_READ_CONCURRENCY = 4;
// A run can take hours; each wait is bounded so a wait that lost its event looks again.
const WAIT_SLICE = Duration.minutes(10);
const USAGE_ROWS = 5_000;
const FINDINGS_CACHE_SIZE = 500;
const MEMBER_SYNC_COOLDOWN = Duration.minutes(1);

type Failure = PlaybookError;
type InputOf<S extends { readonly Type: unknown }> = S["Type"];

export class Playbook extends Context.Service<
  Playbook,
  {
    readonly library: (caller: PlaybookCaller) => Effect.Effect<PlaybookLibrary, Failure>;
    readonly workflow: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookWorkflowInput>,
    ) => Effect.Effect<PlaybookWorkflowDetail, Failure>;
    readonly setFavorite: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookSetFavoriteInput>,
    ) => Effect.Effect<void, Failure>;
    /** Records that a prompt was put in a composer. Nothing is sent. */
    readonly recordInsert: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookRecordInsertInput>,
    ) => Effect.Effect<{ readonly executionId: string }, Failure>;
    readonly history: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookHistoryInput>,
    ) => Effect.Effect<PlaybookHistoryResult, Failure>;
    readonly findings: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookFindingsInput>,
    ) => Effect.Effect<PlaybookExecutionFindings, Failure>;
    readonly sync: (caller: PlaybookCaller) => Effect.Effect<PlaybookSyncState, Failure>;
    readonly startAssessment: (
      caller: PlaybookCaller,
      input: PlaybookAssessmentStartInput,
    ) => Effect.Effect<PlaybookAssessmentSummary, Failure>;
    readonly assessments: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookAssessmentsInput>,
    ) => Effect.Effect<PlaybookAssessmentsResult, Failure>;
    readonly assessment: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookAssessmentInput>,
    ) => Effect.Effect<PlaybookAssessmentDetail, Failure>;
    readonly cancelAssessment: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookAssessmentInput>,
    ) => Effect.Effect<PlaybookAssessmentSummary, Failure>;
    readonly continueAssessment: (
      caller: PlaybookCaller,
      input: InputOf<typeof PlaybookAssessmentInput>,
    ) => Effect.Effect<PlaybookAssessmentSummary, Failure>;
    readonly adminOverview: (
      caller: PlaybookCaller,
    ) => Effect.Effect<PlaybookAdminOverview, Failure>;
    readonly configure: (
      caller: PlaybookCaller,
      config: PlaybookConfig,
    ) => Effect.Effect<PlaybookAdminOverview, Failure>;
    readonly proposeChange: (
      caller: PlaybookCaller,
      input: PlaybookProposeChangeInput,
    ) => Effect.Effect<PlaybookProposalResult, Failure>;
  }
>()("t3/playbook/Playbook") {}

const isPlaybookError = Schema.is(PlaybookError);
const fail = (reason: PlaybookError["reason"], detail: string) =>
  new PlaybookError({ reason, detail });
const NOT_AVAILABLE = "The Engineering Playbook is not available.";

/** Turns storage and other unexpected failures into one fixed message; the cause is only logged. */
const guarded = <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, PlaybookError, R> =>
  self.pipe(
    Effect.tapError((error) =>
      isPlaybookError(error)
        ? Effect.void
        : Effect.logWarning("Engineering Playbook storage failed", { cause: error }),
    ),
    Effect.mapError((error) =>
      isPlaybookError(error)
        ? error
        : fail("unavailable", "The Engineering Playbook could not read or write its saved data."),
    ),
  );

const decodeConfig = Schema.decodeUnknownOption(Schema.fromJsonString(PlaybookConfig));
const encodeConfig = Schema.encodeSync(Schema.fromJsonString(PlaybookConfig));
const decodeWarnings = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeWarnings = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const StoredPhases = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    dependsOn: Schema.Array(Schema.String),
  }),
);
const decodePhases = Schema.decodeUnknownOption(Schema.fromJsonString(StoredPhases));
const encodePhases = Schema.encodeSync(Schema.fromJsonString(StoredPhases));
const decodeModelSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));
const encodeModelSelection = Schema.encodeSync(Schema.fromJsonString(ModelSelection));
const isRuntimeMode = Schema.is(RuntimeMode);

interface Snapshot {
  readonly revision: PlaybookRevision;
  readonly catalog: PlaybookCatalog;
  readonly rawCatalog: string;
  readonly warnings: ReadonlyArray<string>;
  readonly byId: ReadonlyMap<string, PlaybookWorkflow>;
}

interface SnapshotRow {
  readonly host: string;
  readonly repository: string;
  readonly ref: string;
  readonly commit: string;
  readonly rawCatalog: string;
  readonly warnings: string;
  readonly syncedAt: string;
}

/** A stored snapshot is checked again on load, so a catalog this build would refuse is never served. */
function snapshotOf(row: SnapshotRow): Snapshot | null {
  const validation = validatePlaybookCatalog(row.rawCatalog);
  if (!validation.ok) return null;
  const catalog = validation.catalog;
  return {
    revision: {
      host: row.host,
      repository: row.repository,
      ref: row.ref,
      commit: row.commit,
      catalogName: catalog.name,
      catalogVersion: catalog.version,
      syncedAt: row.syncedAt,
    },
    catalog,
    rawCatalog: row.rawCatalog,
    warnings: Option.getOrElse(decodeWarnings(row.warnings), () => []),
    byId: new Map(catalog.workflows.map((workflow) => [workflow.id, workflow])),
  };
}

const sameSource = (snapshot: Snapshot, config: PlaybookConfig) =>
  snapshot.revision.host === config.host &&
  snapshot.revision.repository === config.repository &&
  snapshot.revision.ref === config.ref;

/** Administrators see the whole catalog; everyone else never sees rejected workflows. */
const visibleTo = (access: PlaybookAccess, workflow: PlaybookWorkflow) =>
  access.admin || workflow.status !== "rejected";

const suiteMembers = (workflow: PlaybookWorkflow, byId: ReadonlyMap<string, PlaybookWorkflow>) =>
  (workflow.suite?.phases ?? []).flatMap((phase) =>
    phase.workflowIds.flatMap((id) => {
      const member = byId.get(id);
      return member === undefined ? [] : [member];
    }),
  );

/**
 * Why `access` may not start these workflows, if it may not. Returns whether any is still in
 * review, which a person has to acknowledge before an assessment runs it.
 */
function runCheck(
  workflows: ReadonlyArray<PlaybookWorkflow>,
  access: PlaybookAccess,
): { readonly problem: PlaybookError } | { readonly drafts: boolean } {
  if (!access.canRun) {
    return { problem: fail("forbidden", "This session cannot start work in this environment.") };
  }
  let drafts = false;
  for (const workflow of workflows) {
    if (workflow.status === "deprecated") {
      const replacement = workflow.replacedBy === null ? "" : ` Use ${workflow.replacedBy}.`;
      return { problem: fail("retired", `${workflow.id} is retired.${replacement}`) };
    }
    if (workflow.status === "rejected") {
      return { problem: fail("forbidden", `${workflow.id} was rejected and cannot be run.`) };
    }
    if (workflow.status !== "approved") drafts = true;
  }
  if (drafts && !access.canRunDrafts) {
    return {
      problem: fail(
        "draft-not-allowed",
        "This includes workflows still in review, which only administrators can run here.",
      ),
    };
  }
  return { drafts };
}

const SYNC_MESSAGES: Record<RepositoryContentsError["reason"], [PlaybookSyncErrorCode, string]> = {
  "not-found": [
    "not-found",
    "The repository or branch was not found, or this server cannot see it.",
  ],
  unauthorized: [
    "unauthorized",
    "This server's sign-in for that host cannot read the repository. Check Settings → Source control.",
  ],
  "rate-limited": ["rate-limited", "The Git host is rate limiting this server. Try again later."],
  "too-large": ["too-large", "The repository's file list or catalog is too large to read."],
  binary: ["invalid-catalog", "A prompt or catalog file is not UTF-8 text."],
  invalid: ["failed", "The Git host refused the request."],
  failed: ["network", "The Git host could not be reached or returned an error."],
};

/** Fixed text naming at most a catalog entry or field, safe to keep in the sync log. */
class SyncFailure extends Schema.TaggedError<SyncFailure>()("PlaybookSyncFailure", {
  code: PlaybookSyncErrorCode,
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
const isSyncFailure = Schema.is(SyncFailure);

const contentsFailure = (error: RepositoryContentsError) => {
  const [code, message] = SYNC_MESSAGES[error.reason];
  return new SyncFailure({ code, detail: message });
};

interface ExecutionRow {
  readonly executionId: string;
  readonly principal: string;
  readonly workflowId: string;
  readonly workflowTitle: string;
  readonly workflowVersion: string;
  readonly commit: string;
  readonly projectId: string;
  readonly threadId: string | null;
  readonly runId: string | null;
  readonly assessmentId: string | null;
  readonly phaseId: string | null;
  readonly position: number;
  readonly stored: StoredExecutionStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly threadSeen: string | null;
  readonly threadDeletedAt: string | null;
  readonly threadProjectId: string | null;
  readonly liveRunId: string | null;
  readonly runStatus: string | null;
}

interface LiveExecution extends ExecutionRow {
  readonly status: PlaybookExecution["status"];
}

const live = (row: ExecutionRow): LiveExecution => ({
  ...row,
  status: executionStatus({
    stored: row.stored,
    threadState:
      row.threadId === null
        ? null
        : row.threadSeen === null
          ? "missing"
          : row.threadDeletedAt !== null
            ? "deleted"
            : "live",
    runStatus: row.runStatus,
  }),
});

const toExecution = (row: LiveExecution, principal: string): PlaybookExecution => ({
  executionId: row.executionId,
  workflowId: row.workflowId,
  workflowTitle: row.workflowTitle,
  workflowVersion: row.workflowVersion,
  commit: row.commit,
  projectId: row.projectId as ProjectId,
  threadId: row.threadId === null ? null : ThreadId.make(row.threadId),
  assessmentId: row.assessmentId,
  phaseId: row.phaseId,
  status: row.status,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  mine: row.principal === principal,
});

interface AssessmentRow {
  readonly assessmentId: string;
  readonly principal: string;
  readonly title: string;
  readonly suiteId: string | null;
  readonly commit: string;
  readonly projectId: string;
  readonly concurrency: number;
  readonly runtimeMode: string;
  readonly modelSelection: string;
  readonly phases: string;
  readonly status: PlaybookAssessmentStatus;
  readonly proceedPastFailures: number;
  readonly deadlineAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly endedAt: string | null;
}

const ended = (status: PlaybookAssessmentStatus) =>
  status === "completed" || status === "cancelled" || status === "expired";

function summaryOf(
  row: AssessmentRow,
  runs: ReadonlyArray<LiveExecution>,
  principal: string,
): PlaybookAssessmentSummary {
  const count = (statuses: ReadonlyArray<PlaybookExecution["status"]>) =>
    runs.filter((run) => statuses.includes(run.status)).length;
  return {
    assessmentId: row.assessmentId,
    title: row.title,
    suiteId: row.suiteId,
    commit: row.commit,
    projectId: row.projectId as ProjectId,
    status: row.status,
    concurrency: row.concurrency,
    runtimeMode: isRuntimeMode(row.runtimeMode) ? row.runtimeMode : "approval-required",
    deadlineAt: row.deadlineAt,
    total: runs.length,
    queued: count(["queued"]),
    running: count(["running", "inserted"]),
    completed: count(["completed"]),
    failed: count(["failed", "unknown"]),
    cancelled: count(["cancelled"]),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    endedAt: row.endedAt,
    mine: row.principal === principal,
  };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const source = yield* PlaybookSource;
  const threadRuns = yield* PlaybookRuns;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const syncLock = yield* Semaphore.make(1);
  const coordinators = yield* FiberMap.make<string>();
  const findingsCache = new Map<string, Omit<PlaybookExecutionFindings, "executionId">>();

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const readConfig = Effect.gen(function* () {
    const [row] = yield* sql<{ readonly configJson: string }>`
      SELECT config_json AS configJson FROM playbook_config WHERE id = 1`;
    return row === undefined
      ? DEFAULT_PLAYBOOK_CONFIG
      : Option.getOrElse(decodeConfig(row.configJson), () => DEFAULT_PLAYBOOK_CONFIG);
  });
  const config = yield* Ref.make(yield* readConfig.pipe(guarded));

  const readSnapshot = Effect.gen(function* () {
    const [row] = yield* sql<SnapshotRow>`
      SELECT host, repository, ref, commit_sha AS "commit", raw_catalog AS rawCatalog,
        warnings_json AS warnings, synced_at AS syncedAt
      FROM playbook_snapshot WHERE id = 1`;
    return row === undefined ? null : snapshotOf(row);
  });
  const snapshot = yield* Ref.make<Snapshot | null>(yield* readSnapshot.pipe(guarded));

  const readSyncState = Effect.gen(function* () {
    const rows = yield* sql<{
      readonly at: string;
      readonly outcome: PlaybookSyncLogEntry["outcome"];
      readonly code: PlaybookSyncErrorCode | null;
      readonly message: string | null;
    }>`SELECT at, outcome, code, message FROM playbook_sync_log ORDER BY sync_id DESC LIMIT ${SYNC_LOG_KEEP}`;
    const last = rows[0];
    const success = rows.find((row) => row.outcome !== "failed");
    return {
      running: false,
      lastAttemptAt: last?.at ?? null,
      lastSuccessAt: success?.at ?? null,
      lastError:
        last?.outcome === "failed"
          ? { code: last.code ?? "failed", message: last.message ?? "", at: last.at }
          : null,
    } satisfies PlaybookSyncState;
  });
  const syncState = yield* Ref.make<PlaybookSyncState>(yield* readSyncState.pipe(guarded));

  const evictSnapshot = sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM playbook_snapshot`;
        yield* sql`DELETE FROM playbook_prompts`;
      }),
    )
    .pipe(Effect.tap(() => Ref.set(snapshot, null)));

  const currentSnapshot = (current: PlaybookConfig) =>
    Ref.get(snapshot).pipe(
      Effect.map((value) => (value !== null && sameSource(value, current) ? value : null)),
    );

  const promptBody = (path: string) =>
    sql<{ readonly body: string }>`SELECT body FROM playbook_prompts WHERE path = ${path}`.pipe(
      Effect.map(([row]) => row?.body),
    );

  /** The caller's access, failing the same way whether no library exists or it is not theirs. */
  const requireAccess = Effect.fn("Playbook.requireAccess")(function* (caller: PlaybookCaller) {
    const current = yield* Ref.get(config);
    const access = playbookAccess(caller, current);
    if (access === null) return yield* fail("unavailable", NOT_AVAILABLE);
    return { config: current, access };
  });

  const requireLibrary = Effect.fn("Playbook.requireLibrary")(function* (caller: PlaybookCaller) {
    const { config: current, access } = yield* requireAccess(caller);
    if (current.repository === null) return yield* fail("unavailable", NOT_AVAILABLE);
    const loaded = yield* currentSnapshot(current);
    if (loaded === null) {
      return yield* fail("not-synced", "The library has not been synced yet.");
    }
    return { config: current, access, snapshot: loaded };
  });

  const requireAdmin = Effect.fn("Playbook.requireAdmin")(function* (caller: PlaybookCaller) {
    if (!isPlaybookAdmin(caller)) {
      return yield* fail("forbidden", "Only administrators can manage the Engineering Playbook.");
    }
    return yield* Ref.get(config);
  });

  const visibleWorkflow = (access: PlaybookAccess, loaded: Snapshot, workflowId: string) => {
    const workflow = loaded.byId.get(workflowId);
    return workflow !== undefined && visibleTo(access, workflow)
      ? Effect.succeed(workflow)
      : Effect.fail(fail("not-found", `${workflowId} is not in the library.`));
  };

  const requireProject = Effect.fn("Playbook.requireProject")(function* (projectId: ProjectId) {
    const [project] = yield* sql<{ readonly found: number }>`
      SELECT 1 AS found FROM projection_projects WHERE project_id = ${projectId} AND deleted_at IS NULL`;
    if (project === undefined) return yield* fail("not-found", "That project was not found.");
  });

  const repositoryContents = Effect.fn("Playbook.repositoryContents")(function* (host: string) {
    const contents = yield* source.contents(host);
    if (contents === null) {
      return yield* new SyncFailure({
        code: "failed",
        detail: "This server cannot read files from that Git host.",
      });
    }
    return contents;
  });

  const appendLog = Effect.fn("Playbook.appendLog")(function* (entry: PlaybookSyncLogEntry) {
    yield* sql`INSERT INTO playbook_sync_log (at, outcome, commit_sha, code, message)
      VALUES (${entry.at}, ${entry.outcome}, ${entry.commit}, ${entry.code}, ${entry.message})`;
    yield* sql`DELETE FROM playbook_sync_log WHERE sync_id NOT IN (
      SELECT sync_id FROM playbook_sync_log ORDER BY sync_id DESC LIMIT ${SYNC_LOG_KEEP})`;
  });

  const readPrompts = Effect.fn("Playbook.readPrompts")(function* (
    contents: RepositoryContents,
    current: PlaybookConfig & { readonly repository: string },
    catalog: PlaybookCatalog,
    tree: ReadonlyMap<string, RepositoryTreeEntry>,
  ) {
    let total = 0;
    for (const workflow of catalog.workflows) {
      const entry = tree.get(workflow.path);
      if (entry === undefined) {
        return yield* new SyncFailure({
          code: "invalid-catalog",
          detail: `Workflow ${workflow.id}'s prompt file is missing.`,
        });
      }
      if (entry.size > PLAYBOOK_LIMITS.promptBytes) {
        return yield* new SyncFailure({
          code: "too-large",
          detail: `Workflow ${workflow.id}'s prompt is larger than 64 KiB.`,
        });
      }
      total += entry.size;
    }
    if (total > PLAYBOOK_LIMITS.totalPromptBytes) {
      return yield* new SyncFailure({
        code: "too-large",
        detail: "The prompts total more than 8 MiB.",
      });
    }
    const stored = new Map(
      (yield* sql<{ readonly path: string; readonly blobSha: string; readonly body: string }>`
        SELECT path, blob_sha AS blobSha, body FROM playbook_prompts`).map((row) => [
        row.path,
        row,
      ]),
    );
    // Unchanged blobs keep their stored text, so a sync after a small edit reads one file.
    return yield* Effect.forEach(
      catalog.workflows,
      (workflow) => {
        const entry = tree.get(workflow.path)!;
        const known = stored.get(workflow.path);
        const body =
          known !== undefined && known.blobSha === entry.sha
            ? Effect.succeed(known.body)
            : contents
                .readBlob(current.host, current.repository, entry.sha, PLAYBOOK_LIMITS.promptBytes)
                .pipe(Effect.mapError(contentsFailure));
        return body.pipe(Effect.map((text) => ({ workflow, sha: entry.sha, body: text })));
      },
      { concurrency: PROMPT_READ_CONCURRENCY },
    );
  });

  const syncOnce = Effect.gen(function* () {
    const current = yield* Ref.get(config);
    const repository = current.repository;
    if (repository === null) {
      return yield* new SyncFailure({ code: "not-configured", detail: "No repository is set up." });
    }
    if (playbookHostKind(current.host) === null) {
      return yield* new SyncFailure({
        code: "unsupported-host",
        detail:
          "Only github.com, GitHub Enterprise Cloud and Forgejo hosts named like git.example.com work.",
      });
    }
    const source = { ...current, repository };
    const contents = yield* repositoryContents(current.host);
    const commit = yield* contents
      .resolveCommit(current.host, repository, current.ref)
      .pipe(Effect.mapError(contentsFailure));
    const previous = yield* currentSnapshot(current);
    const at = yield* nowIso;
    if (previous !== null && previous.revision.commit === commit) {
      yield* appendLog({ at, outcome: "unchanged", commit, code: null, message: null });
      return "unchanged" as const;
    }
    const entries = yield* contents
      .listTree(current.host, repository, commit, PLAYBOOK_LIMITS.treeEntries)
      .pipe(Effect.mapError(contentsFailure));
    const tree = new Map(entries.map((entry) => [entry.path, entry]));
    const catalogEntry = tree.get("catalog.json");
    if (catalogEntry === undefined) {
      return yield* new SyncFailure({
        code: "invalid-catalog",
        detail: "catalog.json is missing.",
      });
    }
    if (catalogEntry.size > PLAYBOOK_LIMITS.catalogBytes) {
      return yield* new SyncFailure({
        code: "too-large",
        detail: "catalog.json is larger than 1 MiB.",
      });
    }
    const rawCatalog = yield* contents
      .readBlob(current.host, repository, catalogEntry.sha, PLAYBOOK_LIMITS.catalogBytes)
      .pipe(Effect.mapError(contentsFailure));
    const validation = validatePlaybookCatalog(rawCatalog);
    if (!validation.ok) {
      return yield* new SyncFailure({ code: "invalid-catalog", detail: validation.problem });
    }
    const prompts = yield* readPrompts(contents, source, validation.catalog, tree);
    const warnings = prompts.flatMap(({ workflow, body }) =>
      promptMetadataWarnings(workflow, body),
    );
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM playbook_snapshot`;
        yield* sql`INSERT INTO playbook_snapshot
          (id, host, repository, ref, commit_sha, raw_catalog, warnings_json, synced_at)
          VALUES (1, ${current.host}, ${repository}, ${current.ref}, ${commit}, ${rawCatalog},
            ${encodeWarnings(warnings)}, ${at})`;
        yield* sql`DELETE FROM playbook_prompts`;
        for (const prompt of prompts) {
          yield* sql`INSERT INTO playbook_prompts (path, blob_sha, body)
            VALUES (${prompt.workflow.path}, ${prompt.sha}, ${prompt.body})`;
        }
        yield* appendLog({ at, outcome: "updated", commit, code: null, message: null });
      }),
    );
    yield* Ref.set(
      snapshot,
      snapshotOf({
        host: current.host,
        repository,
        ref: current.ref,
        commit,
        rawCatalog,
        warnings: encodeWarnings(warnings),
        syncedAt: at,
      }),
    );
    return "updated" as const;
  });

  /** One sync at a time; a failure is recorded and kept out of the snapshot. */
  const runSync = syncLock
    .withPermits(1)(
      Effect.gen(function* () {
        const startedAt = yield* nowIso;
        yield* Ref.update(syncState, (state) => ({
          ...state,
          running: true,
          lastAttemptAt: startedAt,
        }));
        const outcome = yield* syncOnce.pipe(Effect.result);
        const at = yield* nowIso;
        if (outcome._tag === "Success") {
          yield* Ref.update(syncState, (state) => ({
            ...state,
            running: false,
            lastSuccessAt: at,
            lastError: null,
          }));
          return;
        }
        const error = outcome.failure;
        const failure = isSyncFailure(error)
          ? error
          : new SyncFailure({ code: "failed", detail: "The library could not be saved." });
        if (!isSyncFailure(error)) {
          yield* Effect.logWarning("Engineering Playbook sync failed", { cause: error });
        }
        // A repository this server can no longer read is not served from an old copy either.
        if (failure.code === "not-found" || failure.code === "unauthorized") {
          yield* evictSnapshot.pipe(Effect.ignore);
        }
        if (failure.code !== "not-configured") {
          yield* appendLog({
            at,
            outcome: "failed",
            commit: null,
            code: failure.code,
            message: failure.detail,
          }).pipe(Effect.ignore);
        }
        yield* Ref.update(syncState, (state) => ({
          ...state,
          running: false,
          lastError: { code: failure.code, message: failure.detail, at },
        }));
      }),
    )
    .pipe(
      Effect.onInterrupt(() => Ref.update(syncState, (state) => ({ ...state, running: false }))),
    );

  const backgroundSync = Ref.get(config).pipe(
    Effect.flatMap((current) => (current.repository === null ? Effect.void : runSync)),
    Effect.catchCause((cause) =>
      Effect.logWarning("Engineering Playbook background sync failed", { cause }),
    ),
  );

  // A launched run's status is read from its thread. A prompt put in a composer counts the first
  // run its thread started after it was put there.
  const executionSelect = sql`
    SELECT e.execution_id AS executionId, e.principal, e.workflow_id AS workflowId,
      e.workflow_title AS workflowTitle, e.workflow_version AS workflowVersion,
      e.commit_sha AS "commit", e.project_id AS projectId, e.thread_id AS threadId,
      e.run_id AS runId, e.assessment_id AS assessmentId, e.phase_id AS phaseId, e.position,
      e.status AS stored, e.created_at AS createdAt, e.updated_at AS updatedAt,
      t.thread_id AS threadSeen, t.deleted_at AS threadDeletedAt, t.project_id AS threadProjectId,
      COALESCE(e.run_id, (
        SELECT r.run_id FROM orchestration_v2_projection_runs r
        WHERE r.thread_id = e.thread_id AND r.requested_at >= e.created_at
        ORDER BY r.ordinal ASC LIMIT 1
      )) AS liveRunId,
      (SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.run_id = COALESCE(e.run_id, (
        SELECT r2.run_id FROM orchestration_v2_projection_runs r2
        WHERE r2.thread_id = e.thread_id AND r2.requested_at >= e.created_at
        ORDER BY r2.ordinal ASC LIMIT 1
      ))) AS runStatus
    FROM playbook_executions e
    LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = e.thread_id`;

  const assessmentRuns = (assessmentIds: ReadonlyArray<string>) =>
    assessmentIds.length === 0
      ? Effect.succeed([] as ReadonlyArray<LiveExecution>)
      : sql<ExecutionRow>`${executionSelect}
          WHERE e.assessment_id IN ${sql.in(assessmentIds)} ORDER BY e.position ASC`.pipe(
          Effect.map((rows) => rows.map(live)),
        );

  const assessmentSelect = sql`
    SELECT assessment_id AS assessmentId, principal, title, suite_id AS suiteId,
      commit_sha AS "commit", project_id AS projectId, concurrency, runtime_mode AS runtimeMode,
      model_selection_json AS modelSelection, phases_json AS phases, status,
      proceed_past_failures AS proceedPastFailures, deadline_at AS deadlineAt,
      created_at AS createdAt, updated_at AS updatedAt, ended_at AS endedAt
    FROM playbook_assessments`;

  const readAssessment = (assessmentId: string) =>
    sql<AssessmentRow>`${assessmentSelect} WHERE assessment_id = ${assessmentId}`.pipe(
      Effect.map(([row]) => row),
    );

  /** An assessment the caller may see: their own, or any for an administrator. */
  const ownedAssessment = Effect.fn("Playbook.ownedAssessment")(function* (
    caller: PlaybookCaller,
    access: PlaybookAccess,
    assessmentId: string,
  ) {
    const row = yield* readAssessment(assessmentId);
    if (row === undefined || (!access.admin && row.principal !== playbookPrincipal(caller))) {
      return yield* fail("not-found", "That assessment was not found.");
    }
    return row;
  });

  /** The reply of a finished run, read as untrusted text for its findings block. */
  const findingsOf = Effect.fn("Playbook.findingsOf")(function* (row: LiveExecution) {
    const base = {
      workflowId: row.workflowId,
      workflowTitle: row.workflowTitle,
      threadId: row.threadId === null ? null : ThreadId.make(row.threadId),
    };
    if (row.threadId === null || row.liveRunId === null || row.status !== "completed") {
      const state =
        row.status === "failed" || row.status === "cancelled" || row.status === "unknown"
          ? ("none" as const)
          : ("pending" as const);
      return { ...base, state, findings: [], problem: null };
    }
    const cached = findingsCache.get(row.liveRunId);
    if (cached !== undefined) return cached;
    const reply = yield* threadRuns.reply(ThreadId.make(row.threadId), row.liveRunId as RunId);
    if (reply === null) {
      return { ...base, state: "pending" as const, findings: [], problem: null };
    }
    const parsed = parsePlaybookFindings(reply, row.executionId);
    const result = {
      ...base,
      state: parsed.state,
      findings: parsed.state === "parsed" ? parsed.findings : [],
      problem: parsed.state === "invalid" ? parsed.problem : null,
    };
    if (findingsCache.size >= FINDINGS_CACHE_SIZE) {
      const oldest = findingsCache.keys().next().value;
      if (oldest !== undefined) findingsCache.delete(oldest);
    }
    findingsCache.set(row.liveRunId, result);
    return result;
  });

  const clearPendingPrompts = (assessmentId: string) =>
    sql`UPDATE playbook_executions SET pending_prompt = NULL WHERE assessment_id = ${assessmentId}`;

  /** Ends an assessment; whatever had not started is cancelled and every waiting prompt cleared. */
  const endAssessment = Effect.fn("Playbook.endAssessment")(function* (
    assessmentId: string,
    status: PlaybookAssessmentStatus,
  ) {
    const at = yield* nowIso;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        if (status !== "completed") {
          yield* sql`UPDATE playbook_executions SET status = 'cancelled', updated_at = ${at}
            WHERE assessment_id = ${assessmentId} AND status = 'queued'`;
        }
        yield* clearPendingPrompts(assessmentId);
        yield* sql`UPDATE playbook_assessments SET status = ${status}, updated_at = ${at},
          ended_at = ${at} WHERE assessment_id = ${assessmentId}`;
      }),
    );
    yield* threadRuns.assessmentChanged(assessmentId, status);
  });

  const launchRun = Effect.fn("Playbook.launchRun")(function* (
    assessment: AssessmentRow,
    run: LiveExecution,
    modelSelection: ModelSelection,
    runtimeMode: RuntimeMode,
  ) {
    const [pending] = yield* sql<{ readonly prompt: string | null }>`
      SELECT pending_prompt AS prompt FROM playbook_executions WHERE execution_id = ${run.executionId}`;
    const at = yield* nowIso;
    if (pending?.prompt == null) {
      yield* sql`UPDATE playbook_executions SET status = 'failed', updated_at = ${at}
        WHERE execution_id = ${run.executionId}`;
      return;
    }
    const launched = yield* threadRuns
      .launch({
        executionId: run.executionId,
        projectId: assessment.projectId as ProjectId,
        title: `${run.workflowId} · ${run.workflowTitle}`.slice(0, 200),
        prompt: pending.prompt,
        modelSelection,
        runtimeMode,
      })
      .pipe(Effect.result);
    if (launched._tag === "Failure") {
      yield* Effect.logWarning("Engineering Playbook could not start an assessment run", {
        assessmentId: assessment.assessmentId,
        executionId: run.executionId,
        cause: launched.failure,
      });
      yield* sql`UPDATE playbook_executions SET status = 'failed', pending_prompt = NULL,
        updated_at = ${at} WHERE execution_id = ${run.executionId}`;
      return;
    }
    yield* sql`UPDATE playbook_executions SET status = 'running', thread_id = ${launched.success.threadId},
      run_id = ${launched.success.runId}, pending_prompt = NULL, updated_at = ${at}
      WHERE execution_id = ${run.executionId}`;
  });

  /** Until a running run may have ended, the deadline passes, or a slice runs out. */
  const waitForRuns = (
    assessment: AssessmentRow,
    running: ReadonlyArray<LiveExecution>,
    deadlineMillis: number | null,
    nowMillis: number,
  ) =>
    threadRuns.waitForAny(
      running.flatMap((run) =>
        run.threadId === null
          ? []
          : [
              {
                projectId: assessment.projectId as ProjectId,
                threadId: ThreadId.make(run.threadId),
                runId: run.liveRunId === null ? null : (run.liveRunId as RunId),
              },
            ],
      ),
      deadlineMillis === null
        ? WAIT_SLICE
        : Duration.millis(
            Math.max(0, Math.min(deadlineMillis - nowMillis, Duration.toMillis(WAIT_SLICE))),
          ),
    );

  /** Starts queued runs as slots and phases allow, until every run has finished. */
  const coordinate = Effect.fn("Playbook.coordinate")(
    function* (assessmentId: string) {
      while (true) {
        const assessment = yield* readAssessment(assessmentId);
        if (assessment === undefined || assessment.status !== "running") return;
        const modelSelection = Option.getOrUndefined(
          decodeModelSelection(assessment.modelSelection),
        );
        const phases = Option.getOrUndefined(decodePhases(assessment.phases));
        if (
          modelSelection === undefined ||
          phases === undefined ||
          !isRuntimeMode(assessment.runtimeMode)
        ) {
          yield* endAssessment(assessmentId, "cancelled");
          return;
        }
        const current = yield* assessmentRuns([assessmentId]);
        const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
        const deadlineMillis =
          assessment.deadlineAt === null ? null : Date.parse(assessment.deadlineAt);
        if (deadlineMillis !== null && nowMillis >= deadlineMillis) {
          // Runs already under way finish; nothing new starts.
          yield* endAssessment(assessmentId, "expired");
          return;
        }
        const step = nextAssessmentStep({
          phases,
          runs: current.map((run) => ({
            executionId: run.executionId,
            phaseId: run.phaseId ?? "",
            status: run.status,
          })),
          concurrency: assessment.concurrency,
          proceedPastFailures: assessment.proceedPastFailures === 1,
        });
        if (step.state === "done") {
          yield* endAssessment(assessmentId, "completed");
          return;
        }
        if (step.state === "blocked") {
          const at = yield* nowIso;
          yield* sql`UPDATE playbook_assessments SET status = 'blocked', updated_at = ${at}
          WHERE assessment_id = ${assessmentId} AND status = 'running'`;
          yield* threadRuns.assessmentChanged(assessmentId, "blocked");
          return;
        }
        for (const executionId of step.launch) {
          const run = current.find((candidate) => candidate.executionId === executionId);
          if (run !== undefined) {
            yield* launchRun(assessment, run, modelSelection, assessment.runtimeMode);
          }
        }
        if (step.launch.length > 0) continue;
        const running = current.filter((run) => run.status === "running");
        yield* waitForRuns(assessment, running, deadlineMillis, nowMillis);
      }
    },
    (effect, assessmentId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Engineering Playbook assessment stopped unexpectedly", {
            assessmentId,
            cause,
          }),
        ),
      ),
  );

  const runCoordinator = (assessmentId: string) =>
    FiberMap.run(coordinators, assessmentId, coordinate(assessmentId));

  const interruptRuns = Effect.fn("Playbook.interruptRuns")(function* (
    assessment: AssessmentRow,
    executions: ReadonlyArray<LiveExecution>,
  ) {
    yield* Effect.forEach(
      executions.filter((run) => run.status === "running" && run.threadId !== null),
      (run) =>
        threadRuns.interrupt({
          projectId: assessment.projectId as ProjectId,
          threadId: ThreadId.make(run.threadId!),
          runId: run.liveRunId === null ? null : (run.liveRunId as RunId),
        }),
      { discard: true, concurrency: 4 },
    );
  });

  const library: Playbook["Service"]["library"] = Effect.fn("Playbook.library")(function* (caller) {
    const current = yield* Ref.get(config);
    const access = playbookAccess(caller, current);
    if (access === null) return { state: "unavailable" as const };
    if (current.repository === null) return { state: "not-configured" as const, access };
    const loaded = yield* currentSnapshot(current);
    const sync = yield* Ref.get(syncState);
    const principal = playbookPrincipal(caller);
    const workflows = (loaded?.catalog.workflows ?? []).filter((workflow) =>
      visibleTo(access, workflow),
    );
    const known = new Set(workflows.map((workflow) => workflow.id));
    const favorites = yield* sql<{ readonly workflowId: string }>`
      SELECT workflow_id AS workflowId FROM playbook_favorites WHERE principal = ${principal}
      ORDER BY created_at DESC`;
    const recent = yield* sql<{ readonly workflowId: string; readonly usedAt: string }>`
      SELECT workflow_id AS workflowId, MAX(created_at) AS usedAt FROM playbook_executions
      WHERE principal = ${principal} GROUP BY workflow_id ORDER BY usedAt DESC LIMIT 12`;
    return {
      state: "ready" as const,
      access,
      revision: loaded?.revision ?? null,
      sync,
      workflows,
      categories: (loaded?.catalog.categories ?? []).flatMap((category) => {
        const count = workflows.filter((workflow) => workflow.category === category.id).length;
        return count === 0 ? [] : [{ ...category, count }];
      }),
      favorites: favorites.map((row) => row.workflowId).filter((id) => known.has(id)),
      recent: recent.filter((row) => known.has(row.workflowId)),
    };
  }, guarded);

  const workflow: Playbook["Service"]["workflow"] = Effect.fn("Playbook.workflow")(function* (
    caller,
    input,
  ) {
    const { access, snapshot: loaded } = yield* requireLibrary(caller);
    const found = yield* visibleWorkflow(access, loaded, input.workflowId);
    const markdown = yield* promptBody(found.path);
    if (markdown === undefined) {
      return yield* fail("not-found", `${found.id}'s prompt is missing from the synced copy.`);
    }
    return {
      workflow: found,
      revision: loaded.revision,
      markdown,
      prompt: extractCopyablePrompt(markdown),
    };
  }, guarded);

  const setFavorite: Playbook["Service"]["setFavorite"] = Effect.fn("Playbook.setFavorite")(
    function* (caller, input) {
      const { access } = yield* requireAccess(caller);
      const principal = playbookPrincipal(caller);
      if (!input.favorite) {
        yield* sql`DELETE FROM playbook_favorites
          WHERE principal = ${principal} AND workflow_id = ${input.workflowId}`;
        return;
      }
      const { snapshot: loaded } = yield* requireLibrary(caller);
      yield* visibleWorkflow(access, loaded, input.workflowId);
      const at = yield* nowIso;
      yield* sql`INSERT INTO playbook_favorites (principal, workflow_id, created_at)
        VALUES (${principal}, ${input.workflowId}, ${at})
        ON CONFLICT (principal, workflow_id) DO NOTHING`;
    },
    guarded,
  );

  const recordInsert: Playbook["Service"]["recordInsert"] = Effect.fn("Playbook.recordInsert")(
    function* (caller, input) {
      const { access, snapshot: loaded } = yield* requireLibrary(caller);
      const found = yield* visibleWorkflow(access, loaded, input.workflowId);
      if (input.commit !== loaded.revision.commit) {
        return yield* fail(
          "stale-revision",
          "The library changed since this prompt was opened. Open it again.",
        );
      }
      const check = runCheck(
        found.kind === "suite" ? [found, ...suiteMembers(found, loaded.byId)] : [found],
        access,
      );
      if ("problem" in check) return yield* check.problem;
      yield* requireProject(input.projectId);
      if (input.threadId !== null) {
        const thread = yield* threadRuns.threadOf(input.threadId);
        // A new chat's thread does not exist until its first message is sent.
        if (thread !== null && (thread.deleted || thread.projectId !== input.projectId)) {
          return yield* fail("invalid-input", "That chat is not in the chosen project.");
        }
      }
      const executionId = yield* random.uuidV7();
      const at = yield* nowIso;
      yield* sql`INSERT INTO playbook_executions (execution_id, principal, workflow_id,
          workflow_title, workflow_version, commit_sha, project_id, thread_id, status,
          created_at, updated_at)
        VALUES (${executionId}, ${playbookPrincipal(caller)}, ${found.id}, ${found.title},
          ${found.version}, ${loaded.revision.commit}, ${input.projectId}, ${input.threadId},
          'inserted', ${at}, ${at})`;
      return { executionId };
    },
    guarded,
  );

  const history: Playbook["Service"]["history"] = Effect.fn("Playbook.history")(function* (
    caller,
    input,
  ) {
    const { access } = yield* requireAccess(caller);
    if (input.scope === "all" && !access.admin) {
      return yield* fail("forbidden", "Only administrators can see everyone's runs.");
    }
    const principal = playbookPrincipal(caller);
    const owner = input.scope === "all" ? sql`1 = 1` : sql`e.principal = ${principal}`;
    const before = input.before === undefined ? sql`1 = 1` : sql`e.created_at < ${input.before}`;
    const rows = yield* sql<ExecutionRow>`${executionSelect}
      WHERE ${owner} AND ${before} ORDER BY e.created_at DESC LIMIT ${input.limit + 1}`;
    return {
      executions: rows.slice(0, input.limit).map((row) => toExecution(live(row), principal)),
      hasMore: rows.length > input.limit,
    };
  }, guarded);

  const findings: Playbook["Service"]["findings"] = Effect.fn("Playbook.findings")(function* (
    caller,
    input,
  ) {
    const { access } = yield* requireAccess(caller);
    const [row] = yield* sql<ExecutionRow>`${executionSelect}
      WHERE e.execution_id = ${input.executionId}`;
    if (row === undefined || (!access.admin && row.principal !== playbookPrincipal(caller))) {
      return yield* fail("not-found", "That run was not found.");
    }
    return { executionId: row.executionId, ...(yield* findingsOf(live(row))) };
  }, guarded);

  const sync: Playbook["Service"]["sync"] = Effect.fn("Playbook.sync")(function* (caller) {
    const { config: current, access } = yield* requireAccess(caller);
    if (current.repository === null) return yield* fail("unavailable", NOT_AVAILABLE);
    if (!access.admin && !access.canRun) {
      return yield* fail("forbidden", "This session cannot sync the library.");
    }
    // Anyone allowed can refresh the library, but only administrators can make host calls back to back.
    const state = yield* Ref.get(syncState);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const lastAttempt = state.lastAttemptAt === null ? null : Date.parse(state.lastAttemptAt);
    if (
      !access.admin &&
      lastAttempt !== null &&
      now - lastAttempt < Duration.toMillis(MEMBER_SYNC_COOLDOWN)
    ) {
      return state;
    }
    yield* runSync;
    return yield* Ref.get(syncState);
  }, guarded);

  const startAssessment: Playbook["Service"]["startAssessment"] = Effect.fn(
    "Playbook.startAssessment",
  )(function* (caller, input) {
    const { access, snapshot: loaded } = yield* requireLibrary(caller);
    if (input.commit !== loaded.revision.commit) {
      return yield* fail(
        "stale-revision",
        "The library changed since this assessment was reviewed. Review it again.",
      );
    }
    let title: string;
    let suiteId: string | null = null;
    let suite: PlaybookWorkflow | null = null;
    let phases: ReadonlyArray<
      Pick<PlaybookSuitePhase, "id" | "title" | "dependsOn" | "workflowIds">
    >;
    if (input.source.kind === "suite") {
      const found = yield* visibleWorkflow(access, loaded, input.source.suiteId);
      if (found.suite === null) {
        return yield* fail("invalid-input", `${found.id} is not a coordinated audit.`);
      }
      suite = found;
      suiteId = found.id;
      title = found.title;
      phases = found.suite.phases;
    } else {
      const ids = input.source.workflowIds;
      if (new Set(ids).size !== ids.length) {
        return yield* fail("invalid-input", "A workflow is picked more than once.");
      }
      for (const id of ids) {
        const found = yield* visibleWorkflow(access, loaded, id);
        if (found.kind === "suite") {
          return yield* fail(
            "invalid-input",
            `${found.id} is an audit itself; pick its workflows.`,
          );
        }
      }
      title = `Assessment of ${ids.length} workflows`;
      phases = [{ id: "selection", title: "Selected workflows", dependsOn: [], workflowIds: ids }];
    }
    const members = phases.flatMap((phase) =>
      phase.workflowIds.map((id) => ({ phaseId: phase.id, workflow: loaded.byId.get(id)! })),
    );
    if (members.length > PLAYBOOK_LIMITS.workflowsPerAssessment) {
      return yield* fail("invalid-input", "An assessment runs at most 25 workflows.");
    }
    const check = runCheck(
      suite === null
        ? members.map((member) => member.workflow)
        : [suite, ...members.map((m) => m.workflow)],
      access,
    );
    if ("problem" in check) return yield* check.problem;
    const reviewed =
      suite === null
        ? members.every((member) => member.workflow.status === "approved")
        : suiteIsApproved(suite, loaded.byId);
    if (!reviewed && !input.acknowledgeDrafts) {
      return yield* fail(
        "draft-not-allowed",
        "Some of these workflows are still in review. Confirm that you want to run them.",
      );
    }
    // Runs share the project folder, so workflows that may change files take turns.
    if (input.concurrency > 1 && members.some((member) => member.workflow.mode !== "read-only")) {
      return yield* fail(
        "invalid-input",
        "Workflows that may change files run one at a time. Set concurrency to 1.",
      );
    }
    if (Object.keys(input.parameters).length > PLAYBOOK_LIMITS.parameters) {
      return yield* fail("invalid-input", "Too many parameters.");
    }
    const modeDenial = managedRuntimeModeDenial(managedPolicy.summary, input.runtimeMode);
    if (modeDenial !== undefined) return yield* fail("forbidden", modeDenial);
    yield* requireProject(input.projectId);

    const prompts = yield* Effect.forEach(members, ({ workflow: member }) =>
      promptBody(member.path).pipe(
        Effect.flatMap((markdown) =>
          markdown === undefined
            ? Effect.fail(
                fail("not-found", `${member.id}'s prompt is missing from the synced copy.`),
              )
            : Effect.succeed(
                composePlaybookPrompt({
                  workflow: member,
                  revision: loaded.revision,
                  prompt: extractCopyablePrompt(markdown),
                  values: input.parameters,
                }),
              ),
        ),
      ),
    );

    const assessmentId = yield* random.uuidV7();
    const now = yield* DateTime.now;
    const at = DateTime.formatIso(now);
    const deadlineAt =
      input.maxDurationMinutes === null
        ? null
        : DateTime.formatIso(DateTime.add(now, { minutes: input.maxDurationMinutes }));
    const principal = playbookPrincipal(caller);
    const executionIds = yield* Effect.forEach(members, () => random.uuidV7());
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT INTO playbook_assessments (assessment_id, principal, title, suite_id,
            commit_sha, project_id, concurrency, runtime_mode, model_selection_json, phases_json,
            status, deadline_at, created_at, updated_at)
          VALUES (${assessmentId}, ${principal}, ${title}, ${suiteId}, ${loaded.revision.commit},
            ${input.projectId}, ${input.concurrency}, ${input.runtimeMode},
            ${encodeModelSelection(input.modelSelection)},
            ${encodePhases(phases.map(({ id, title: phaseTitle, dependsOn }) => ({ id, title: phaseTitle, dependsOn })))},
            'running', ${deadlineAt}, ${at}, ${at})`;
        for (const [index, member] of members.entries()) {
          yield* sql`INSERT INTO playbook_executions (execution_id, principal, workflow_id,
              workflow_title, workflow_version, commit_sha, project_id, assessment_id, phase_id,
              position, status, created_at, updated_at, pending_prompt)
            VALUES (${executionIds[index]!}, ${principal}, ${member.workflow.id},
              ${member.workflow.title}, ${member.workflow.version}, ${loaded.revision.commit},
              ${input.projectId}, ${assessmentId}, ${member.phaseId}, ${index}, 'queued', ${at},
              ${at}, ${prompts[index]!})`;
        }
      }),
    );
    yield* runCoordinator(assessmentId);
    const row = yield* readAssessment(assessmentId);
    return summaryOf(row!, yield* assessmentRuns([assessmentId]), principal);
  }, guarded);

  const assessments: Playbook["Service"]["assessments"] = Effect.fn("Playbook.assessments")(
    function* (caller, input) {
      const { access } = yield* requireAccess(caller);
      if (input.scope === "all" && !access.admin) {
        return yield* fail("forbidden", "Only administrators can see everyone's assessments.");
      }
      const principal = playbookPrincipal(caller);
      const rows =
        input.scope === "all"
          ? yield* sql<AssessmentRow>`${assessmentSelect} ORDER BY created_at DESC LIMIT ${input.limit}`
          : yield* sql<AssessmentRow>`${assessmentSelect} WHERE principal = ${principal}
              ORDER BY created_at DESC LIMIT ${input.limit}`;
      const runs = yield* assessmentRuns(rows.map((row) => row.assessmentId));
      return {
        assessments: rows.map((row) =>
          summaryOf(
            row,
            runs.filter((run) => run.assessmentId === row.assessmentId),
            principal,
          ),
        ),
      };
    },
    guarded,
  );

  const assessment: Playbook["Service"]["assessment"] = Effect.fn("Playbook.assessment")(function* (
    caller,
    input,
  ) {
    const { access } = yield* requireAccess(caller);
    const row = yield* ownedAssessment(caller, access, input.assessmentId);
    const principal = playbookPrincipal(caller);
    const runs = yield* assessmentRuns([row.assessmentId]);
    const reports = yield* Effect.forEach(
      runs,
      (run) =>
        findingsOf(run).pipe(Effect.map((report) => ({ executionId: run.executionId, ...report }))),
      { concurrency: 4 },
    );
    return {
      assessment: summaryOf(row, runs, principal),
      executions: runs.map((run) => toExecution(run, principal)),
      reports,
    };
  }, guarded);

  const cancelAssessment: Playbook["Service"]["cancelAssessment"] = Effect.fn(
    "Playbook.cancelAssessment",
  )(function* (caller, input) {
    const { access } = yield* requireAccess(caller);
    if (!access.canRun) return yield* fail("forbidden", "This session cannot stop work here.");
    const row = yield* ownedAssessment(caller, access, input.assessmentId);
    const principal = playbookPrincipal(caller);
    if (!ended(row.status)) {
      yield* FiberMap.remove(coordinators, row.assessmentId);
      yield* endAssessment(row.assessmentId, "cancelled");
      yield* interruptRuns(row, yield* assessmentRuns([row.assessmentId]));
    }
    const updated = yield* readAssessment(row.assessmentId);
    return summaryOf(updated!, yield* assessmentRuns([row.assessmentId]), principal);
  }, guarded);

  const continueAssessment: Playbook["Service"]["continueAssessment"] = Effect.fn(
    "Playbook.continueAssessment",
  )(function* (caller, input) {
    const { access } = yield* requireAccess(caller);
    if (!access.canRun) return yield* fail("forbidden", "This session cannot start work here.");
    const row = yield* ownedAssessment(caller, access, input.assessmentId);
    if (row.status !== "blocked") {
      return yield* fail("invalid-input", "Only an assessment waiting on a failure can continue.");
    }
    const at = yield* nowIso;
    yield* sql`UPDATE playbook_assessments SET status = 'running', proceed_past_failures = 1,
      updated_at = ${at} WHERE assessment_id = ${row.assessmentId} AND status = 'blocked'`;
    yield* runCoordinator(row.assessmentId);
    const updated = yield* readAssessment(row.assessmentId);
    return summaryOf(
      updated!,
      yield* assessmentRuns([row.assessmentId]),
      playbookPrincipal(caller),
    );
  }, guarded);

  const usage = Effect.gen(function* () {
    const rows = yield* sql<ExecutionRow>`${executionSelect}
      ORDER BY e.created_at DESC LIMIT ${USAGE_ROWS}`;
    const loaded = yield* Ref.get(snapshot);
    const since = DateTime.toEpochMillis(yield* DateTime.now) - 30 * 24 * 60 * 60 * 1000;
    const byWorkflow = new Map<string, { row: PlaybookUsageRow; people: Set<string> }>();
    for (const raw of rows) {
      const row = live(raw);
      let entry = byWorkflow.get(row.workflowId);
      if (entry === undefined) {
        entry = {
          people: new Set(),
          row: {
            workflowId: row.workflowId,
            workflowTitle: loaded?.byId.get(row.workflowId)?.title ?? row.workflowTitle,
            total: 0,
            last30Days: 0,
            people: 0,
            completed: 0,
            failed: 0,
            lastUsedAt: row.createdAt,
          },
        };
        byWorkflow.set(row.workflowId, entry);
      }
      entry.people.add(row.principal);
      entry.row = {
        ...entry.row,
        total: entry.row.total + 1,
        last30Days: entry.row.last30Days + (Date.parse(row.createdAt) >= since ? 1 : 0),
        people: entry.people.size,
        completed: entry.row.completed + (row.status === "completed" ? 1 : 0),
        failed: entry.row.failed + (row.status === "failed" ? 1 : 0),
      };
    }
    return [...byWorkflow.values()]
      .map((entry) => entry.row)
      .sort((a, b) => b.total - a.total || a.workflowId.localeCompare(b.workflowId));
  });

  const overview = Effect.gen(function* () {
    const current = yield* Ref.get(config);
    const loaded = yield* currentSnapshot(current);
    const syncLog = yield* sql<PlaybookSyncLogEntry>`
      SELECT at, outcome, commit_sha AS "commit", code, message FROM playbook_sync_log
      ORDER BY sync_id DESC LIMIT 50`;
    return {
      config: current,
      sync: yield* Ref.get(syncState),
      revision: loaded?.revision ?? null,
      warnings: loaded?.warnings ?? [],
      syncLog,
      usage: yield* usage,
    } satisfies PlaybookAdminOverview;
  });

  const adminOverview: Playbook["Service"]["adminOverview"] = Effect.fn("Playbook.adminOverview")(
    function* (caller) {
      yield* requireAdmin(caller);
      return yield* overview;
    },
    guarded,
  );

  const configure: Playbook["Service"]["configure"] = Effect.fn("Playbook.configure")(function* (
    caller,
    input,
  ) {
    const previous = yield* requireAdmin(caller);
    if (playbookHostKind(input.host) === null) {
      return yield* fail(
        "invalid-input",
        "Only github.com, GitHub Enterprise Cloud and Forgejo hosts named like git.example.com work.",
      );
    }
    const next: PlaybookConfig = {
      ...input,
      allowedSessionIds: [...new Set(input.allowedSessionIds)],
    };
    const at = yield* nowIso;
    yield* sql`INSERT INTO playbook_config (id, config_json, updated_at)
      VALUES (1, ${encodeConfig(next)}, ${at})
      ON CONFLICT (id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`;
    yield* Ref.set(config, next);
    const moved =
      previous.repository !== next.repository ||
      previous.host !== next.host ||
      previous.ref !== next.ref;
    if (moved) {
      // Prompts from the old source never show under the new one.
      yield* evictSnapshot;
      yield* Ref.update(syncState, (state) => ({ ...state, lastError: null, lastSuccessAt: null }));
      if (next.repository !== null) yield* Effect.forkIn(backgroundSync, scope);
    }
    return yield* overview;
  }, guarded);

  const proposeChange: Playbook["Service"]["proposeChange"] = Effect.fn("Playbook.proposeChange")(
    function* (caller, input) {
      const { config: current, access, snapshot: loaded } = yield* requireLibrary(caller);
      if (!access.canPropose) {
        return yield* fail(
          "forbidden",
          "Proposing changes needs an administrator session that can write to source control.",
        );
      }
      const prompts = new Map(
        (yield* sql<{ readonly path: string; readonly body: string }>`
          SELECT path, body FROM playbook_prompts`).map((row) => [row.path, row.body]),
      );
      const planning = planPlaybookProposal({
        rawCatalog: loaded.rawCatalog,
        promptAt: (path) => prompts.get(path),
        change: input,
      });
      if (!planning.ok) return yield* fail("invalid-input", planning.problem);
      const contents = yield* repositoryContents(current.host).pipe(
        Effect.mapError(() =>
          fail("proposal-failed", "This server cannot write to that Git host."),
        ),
      );
      const stamp = (yield* nowIso).replace(/[^0-9]/g, "").slice(0, 14);
      const branch = `playbook/${planning.plan.branchSlug}-${stamp}`;
      const body = [
        input.note.trim(),
        "",
        "### Changes",
        "",
        ...planning.plan.changes.map((change) => `- ${change}`),
        "",
        `Proposed from Stoke's Engineering Playbook administration against ${loaded.revision.commit.slice(0, 12)}. Nothing changes until a maintainer merges this.`,
      ].join("\n");
      const opened = yield* contents
        .proposeChange(current.host, loaded.revision.repository, {
          baseBranch: current.ref,
          baseCommit: loaded.revision.commit,
          branch,
          message: planning.plan.title,
          title: planning.plan.title,
          body,
          files: planning.plan.files,
        })
        .pipe(
          Effect.mapError((error) =>
            fail(
              "proposal-failed",
              error.reason === "unauthorized"
                ? "This server's sign-in for that host cannot open pull requests in the repository."
                : error.reason === "invalid"
                  ? "The Git host refused the change. The branch may have moved; sync and try again."
                  : "The pull request could not be opened.",
            ),
          ),
        );
      return { url: opened.url, number: opened.number, branch };
    },
    guarded,
  );

  // Assessments that were running when the server stopped pick up where they were.
  const unfinished = yield* sql<{ readonly assessmentId: string }>`
    SELECT assessment_id AS assessmentId FROM playbook_assessments WHERE status = 'running'`.pipe(
    Effect.orElseSucceed(() => []),
  );
  for (const { assessmentId } of unfinished) yield* runCoordinator(assessmentId);
  yield* backgroundSync.pipe(
    Effect.repeat(Schedule.spaced(BACKGROUND_SYNC_EVERY)),
    Effect.forkIn(scope),
  );

  return Playbook.of({
    library,
    workflow,
    setFavorite,
    recordInsert,
    history,
    findings,
    sync,
    startAssessment,
    assessments,
    assessment,
    cancelAssessment,
    continueAssessment,
    adminOverview,
    configure,
    proposeChange,
  });
});

/** Needs ThreadLaunchService, ThreadManagementService and SourceControlDrivers from the server. */
export const layer = Layer.effect(Playbook, make).pipe(
  Layer.provide(Layer.merge(layerRuns, layerSource)),
);

/** The service over in-memory runs and source, for tests. */
export const layerWith = Layer.effect(Playbook, make);
