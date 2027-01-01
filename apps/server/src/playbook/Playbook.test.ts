import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  DEFAULT_PLAYBOOK_CONFIG,
  PlaybookError,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type PlaybookAssessmentStartInput,
  type PlaybookConfig,
} from "@t3tools/contracts";
import {
  RepositoryContentsError,
  type RepositoryChangeProposal,
  type RepositoryContents,
} from "@t3tools/source-control-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Persistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as Playbook from "./Playbook.ts";
import {
  fixtureCatalog,
  fixturePrompt,
  fixtureSuite,
  fixtureWorkflow,
} from "./playbookFixtures.ts";
import { PlaybookRuns, PlaybookSource, type PlaybookRunLaunch } from "./playbookPorts.ts";

const admin = {
  sessionId: "admin-session",
  scopes: [
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
    AuthSettingsWriteScope,
    AuthAccessWriteScope,
    AuthSourceControlWriteScope,
  ],
};
const alice = {
  sessionId: "alice",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};
const bob = {
  sessionId: "bob",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};
const project = ProjectId.make("project-1");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-test" };

/** An in-memory GitHub repository the server reads its library from. */
class FakeRepository {
  commit = "a".repeat(40);
  files = new Map<string, string>();
  failure: RepositoryContentsError["reason"] | null = null;
  blobReads = 0;
  resolves = 0;
  readonly proposals: Array<RepositoryChangeProposal> = [];

  publish(
    commit: string,
    workflows: ReadonlyArray<ReturnType<typeof fixtureWorkflow>>,
    prompts: Record<string, string> = {},
  ) {
    this.commit = commit.padEnd(40, "0");
    this.files = new Map([
      ["catalog.json", fixtureCatalog(workflows)],
      ["README.md", "# Example"],
      ...workflows.map(
        (workflow) => [workflow.path, prompts[workflow.id] ?? fixturePrompt(workflow.id)] as const,
      ),
    ]);
  }

  readonly contents: RepositoryContents = {
    resolveCommit: () =>
      (this.resolves++, this.failure === null)
        ? Effect.succeed(this.commit)
        : Effect.fail(new RepositoryContentsError({ reason: this.failure })),
    listTree: () =>
      Effect.succeed(
        [...this.files].map(([path, text]) => ({
          path,
          sha: blobSha(text),
          size: new TextEncoder().encode(text).length,
        })),
      ),
    readBlob: (_host, _repository, sha) => {
      this.blobReads += 1;
      const text = [...this.files.values()].find((candidate) => blobSha(candidate) === sha);
      return text === undefined
        ? Effect.fail(new RepositoryContentsError({ reason: "not-found" }))
        : Effect.succeed(text);
    },
    proposeChange: (_host, _repository, proposal) => {
      this.proposals.push(proposal);
      return Effect.succeed({ url: "https://github.com/example/playbook/pull/7", number: 7 });
    },
  };
}

const blobSha = (text: string) => {
  let hash = 0;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `blob-${(hash >>> 0).toString(16)}-${text.length}`;
};

/**
 * In-memory threads: starting a run writes the rows the orchestrator's projection would, and a
 * run's end is signalled by the test through `finish`.
 */
interface FakeThreads {
  readonly launched: Array<
    PlaybookRunLaunch & { readonly threadId: string; readonly runId: string }
  >;
  readonly launches: Queue.Queue<string>;
  readonly ended: Queue.Queue<void>;
  readonly changes: Queue.Queue<readonly [string, string]>;
  readonly interrupts: Array<string>;
  readonly replies: Map<string, string>;
}

const makeThreads = Effect.gen(function* () {
  return {
    launched: [],
    launches: yield* Queue.unbounded<string>(),
    ended: yield* Queue.unbounded<void>(),
    changes: yield* Queue.unbounded<readonly [string, string]>(),
    interrupts: [],
    replies: new Map(),
  } satisfies FakeThreads;
});

const insertThread = Effect.fn("test.insertThread")(function* (
  threadId: string,
  runId: string | null,
  status = "running",
  offsetSeconds = 0,
) {
  const sql = yield* SqlClient.SqlClient;
  const at = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: offsetSeconds }));
  yield* sql`INSERT OR IGNORE INTO orchestration_v2_projection_threads(thread_id,project_id,title,
      default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
    VALUES(${threadId},${project},'t','codex','approval-required','default',${at},${at},'{}')`;
  if (runId !== null) {
    yield* sql`INSERT OR IGNORE INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
      VALUES(${runId},${threadId},1,'codex',${status},${at},'{}')`;
  }
});

const layerFor = (
  repository: FakeRepository,
  threads: FakeThreads,
  policy?: Parameters<typeof ManagedPolicy.layerTest>[0],
) =>
  Playbook.layerWith.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          PlaybookSource,
          PlaybookSource.of({ contents: () => Effect.succeed(repository.contents) }),
        ),
        Layer.effect(
          PlaybookRuns,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return PlaybookRuns.of({
              launch: (input) =>
                Effect.gen(function* () {
                  const threadId = `playbook:${input.executionId}`;
                  const runId = `run-${input.executionId}`;
                  yield* insertThread(threadId, runId).pipe(
                    Effect.provideService(SqlClient.SqlClient, sql),
                    Effect.orDie,
                  );
                  threads.launched.push({ ...input, threadId, runId });
                  yield* Queue.offer(threads.launches, threadId);
                  return { threadId: ThreadId.make(threadId), runId: RunId.make(runId) };
                }),
              waitForAny: () => Queue.take(threads.ended).pipe(Effect.orDie),
              interrupt: (run) => Effect.sync(() => void threads.interrupts.push(run.threadId)),
              assessmentChanged: (assessmentId, status) =>
                Queue.offer(threads.changes, [assessmentId, status] as const).pipe(Effect.asVoid),
              reply: (_threadId, runId) => Effect.succeed(threads.replies.get(runId) ?? null),
              threadOf: (threadId) =>
                sql<{ readonly projectId: ProjectId; readonly deletedAt: string | null }>`
                  SELECT project_id AS projectId, deleted_at AS deletedAt
                  FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`.pipe(
                  Effect.map(([row]) =>
                    row === undefined
                      ? null
                      : { projectId: row.projectId, deleted: row.deletedAt !== null },
                  ),
                  Effect.orDie,
                ),
            });
          }),
        ),
        ManagedPolicy.layerTest(policy),
      ),
    ),
    Layer.provideMerge(Persistence.layerMemory),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );

/** Runs a test against a fresh database, repository and set of threads, with one project. */
const withPlaybook = <A, E>(
  setup: (repository: FakeRepository) => void,
  test: (
    repository: FakeRepository,
    threads: FakeThreads,
  ) => Effect.Effect<A, E, Playbook.Playbook | SqlClient.SqlClient>,
  policy?: Parameters<typeof ManagedPolicy.layerTest>[0],
) =>
  Effect.gen(function* () {
    const repository = new FakeRepository();
    setup(repository);
    const threads = yield* makeThreads;
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES(${project},'Project','/repo','[]','1','1')`;
      return yield* test(repository, threads);
    }).pipe(Effect.provide(layerFor(repository, threads, policy)));
  });

const isPlaybookError = Schema.is(PlaybookError);
const reasonOf = <A, R>(effect: Effect.Effect<A, PlaybookError, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => (isPlaybookError(error) ? error.reason : error)));

const configure = (patch: Partial<PlaybookConfig> = {}) =>
  Effect.gen(function* () {
    const playbook = yield* Playbook.Playbook;
    yield* playbook.configure(admin, {
      ...DEFAULT_PLAYBOOK_CONFIG,
      repository: "example/playbook",
      accessPolicy: "everyone",
      ...patch,
    });
    yield* playbook.sync(admin);
  });

/** Ends a run the way its provider would, then lets the coordinator look again. */
const finish = (threads: FakeThreads, runId: string, status: "completed" | "failed") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status = ${status} WHERE run_id = ${runId}`;
    yield* Queue.offer(threads.ended, undefined);
  });

/** The coordinator works on its own fiber; this waits for the next status it reports. */
const nextChange = (threads: FakeThreads) => Queue.take(threads.changes);

const startInput = (
  commit: string,
  source: PlaybookAssessmentStartInput["source"],
  patch: Partial<PlaybookAssessmentStartInput> = {},
): PlaybookAssessmentStartInput => ({
  projectId: project,
  source,
  parameters: { repository: "acme/app" },
  concurrency: 1,
  modelSelection,
  runtimeMode: "approval-required",
  maxDurationMinutes: null,
  acknowledgeDrafts: false,
  commit,
  ...patch,
});

const FINDINGS_REPLY = [
  "Done.",
  "```playbook-findings",
  JSON.stringify({
    findings: [
      {
        title: "Session cookie lacks Secure",
        severity: "HIGH",
        confidence: "medium",
        evidence: "auth.ts:12",
      },
      { title: "", severity: "low" },
    ],
  }),
  "```",
].join("\n");

describe("Playbook", () => {
  it.effect("keeps the library hidden from sessions outside its access list", () =>
    withPlaybook(
      (repository) => repository.publish("c1", [fixtureWorkflow({ id: "SEC-01" })]),
      () =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          assert.deepStrictEqual(yield* playbook.library(alice), { state: "unavailable" });
          assert.strictEqual((yield* playbook.library(admin)).state, "not-configured");
          yield* configure({ accessPolicy: "admins" });
          // Configured or not, a session outside the list gets the same answer.
          assert.deepStrictEqual(yield* playbook.library(alice), { state: "unavailable" });
          assert.strictEqual(
            yield* reasonOf(playbook.workflow(alice, { workflowId: "SEC-01" })),
            "unavailable",
          );
          assert.strictEqual(yield* reasonOf(playbook.adminOverview(alice)), "forbidden");
          assert.strictEqual(
            yield* reasonOf(playbook.configure(alice, { ...DEFAULT_PLAYBOOK_CONFIG })),
            "forbidden",
          );
          yield* configure({ accessPolicy: "selected", allowedSessionIds: ["alice" as never] });
          assert.strictEqual((yield* playbook.library(alice)).state, "ready");
          assert.deepStrictEqual(yield* playbook.library(bob), { state: "unavailable" });
        }),
    ),
  );

  it.effect("syncs a validated catalog, reuses unchanged prompts and serves them offline", () =>
    withPlaybook(
      (repository) =>
        repository.publish("c1", [
          fixtureWorkflow({ id: "SEC-01" }),
          fixtureWorkflow({ id: "SEC-02", status: "rejected" }),
        ]),
      (repository) =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          yield* configure();
          const library = yield* playbook.library(alice);
          assert(library.state === "ready");
          assert.strictEqual(library.revision?.commit, repository.commit);
          // Rejected workflows stay out of everyone's library but an administrator's.
          assert.deepStrictEqual(
            library.workflows.map((workflow) => workflow.id),
            ["SEC-01"],
          );
          const adminLibrary = yield* playbook.library(admin);
          assert(adminLibrary.state === "ready");
          assert.strictEqual(adminLibrary.workflows.length, 2);
          const detail = yield* playbook.workflow(alice, { workflowId: "SEC-01" });
          assert.strictEqual(detail.prompt, "Review [repository] for SEC-01.");
          assert.include(detail.markdown, "## Notes");

          const readsBefore = repository.blobReads;
          repository.publish(
            "c2",
            [
              fixtureWorkflow({ id: "SEC-01" }),
              fixtureWorkflow({ id: "SEC-02", status: "rejected" }),
            ],
            { "SEC-02": fixturePrompt("SEC-02", { body: "Changed." }) },
          );
          yield* playbook.sync(admin);
          // The catalog and the one changed prompt.
          assert.strictEqual(repository.blobReads - readsBefore, 2);

          // A member's sync right after another is answered from the last one.
          const resolves = repository.resolves;
          yield* playbook.sync(alice);
          assert.strictEqual(repository.resolves, resolves);
          yield* TestClock.adjust(Duration.minutes(2));

          // GitHub unreachable: the stored copy still serves.
          repository.failure = "failed";
          const state = yield* playbook.sync(alice);
          assert.strictEqual(state.lastError?.code, "network");
          const offline = yield* playbook.library(alice);
          assert(offline.state === "ready");
          assert.strictEqual(offline.revision?.commit, "c2".padEnd(40, "0"));
        }),
    ),
  );

  it.effect(
    "refuses an invalid catalog, keeps the last good copy and drops it when access is lost",
    () =>
      withPlaybook(
        (repository) => repository.publish("c1", [fixtureWorkflow({ id: "SEC-01" })]),
        (repository) =>
          Effect.gen(function* () {
            const playbook = yield* Playbook.Playbook;
            yield* configure();
            repository.publish("c2", [
              fixtureWorkflow({ id: "SEC-01", path: "prompts/../secrets.md" }),
            ]);
            const state = yield* playbook.sync(admin);
            assert.strictEqual(state.lastError?.code, "invalid-catalog");
            assert.include(state.lastError?.message ?? "", "SEC-01");
            const kept = yield* playbook.library(alice);
            assert(kept.state === "ready");
            assert.strictEqual(kept.revision?.commit, "c1".padEnd(40, "0"));
            const overview = yield* playbook.adminOverview(admin);
            assert.strictEqual(overview.syncLog[0]?.outcome, "failed");
            assert.strictEqual(overview.syncLog[0]?.code, "invalid-catalog");

            repository.failure = "unauthorized";
            yield* playbook.sync(admin);
            const revoked = yield* playbook.library(alice);
            assert(revoked.state === "ready");
            assert.strictEqual(revoked.revision, null);
            assert.deepStrictEqual(revoked.workflows, []);
            assert.strictEqual(
              yield* reasonOf(playbook.workflow(alice, { workflowId: "SEC-01" })),
              "not-synced",
            );
          }),
      ),
  );

  it.effect("forgets the old repository's prompts when the source changes", () =>
    withPlaybook(
      (repository) => repository.publish("c1", [fixtureWorkflow({ id: "SEC-01" })]),
      (repository) =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          yield* configure();
          repository.failure = "not-found";
          yield* playbook.configure(admin, {
            ...DEFAULT_PLAYBOOK_CONFIG,
            repository: "example/other",
            accessPolicy: "everyone",
          });
          const library = yield* playbook.library(alice);
          assert(library.state === "ready");
          assert.strictEqual(library.revision, null);
        }),
    ),
  );

  it.effect("keeps each session's favorites, runs and findings to itself", () =>
    withPlaybook(
      (repository) =>
        repository.publish("c1", [
          fixtureWorkflow({ id: "SEC-01" }),
          fixtureWorkflow({ id: "SEC-02" }),
        ]),
      (repository, threads) =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          const sql = yield* SqlClient.SqlClient;
          yield* configure();
          yield* playbook.setFavorite(alice, { workflowId: "SEC-01", favorite: true });
          const { executionId } = yield* playbook.recordInsert(alice, {
            workflowId: "SEC-02",
            commit: repository.commit,
            projectId: project,
            threadId: ThreadId.make("draft-thread"),
          });
          const aliceLibrary = yield* playbook.library(alice);
          const bobLibrary = yield* playbook.library(bob);
          assert(aliceLibrary.state === "ready" && bobLibrary.state === "ready");
          assert.deepStrictEqual(aliceLibrary.favorites, ["SEC-01"]);
          assert.deepStrictEqual(
            aliceLibrary.recent.map((use) => use.workflowId),
            ["SEC-02"],
          );
          assert.deepStrictEqual(bobLibrary.favorites, []);
          assert.deepStrictEqual(bobLibrary.recent, []);

          const mine = yield* playbook.history(alice, { scope: "mine", limit: 10 });
          assert.deepStrictEqual(
            mine.executions.map((execution) => [
              execution.executionId,
              execution.status,
              execution.mine,
            ]),
            [[executionId, "inserted", true]],
          );
          assert.deepStrictEqual(
            (yield* playbook.history(bob, { scope: "mine", limit: 10 })).executions,
            [],
          );
          assert.strictEqual(
            yield* reasonOf(playbook.history(bob, { scope: "all", limit: 10 })),
            "forbidden",
          );
          assert.strictEqual(yield* reasonOf(playbook.findings(bob, { executionId })), "not-found");
          assert.strictEqual((yield* playbook.findings(alice, { executionId })).state, "pending");
          const everyone = yield* playbook.history(admin, { scope: "all", limit: 10 });
          assert.deepStrictEqual(
            everyone.executions.map((execution) => execution.mine),
            [false],
          );

          // Once the person sends it, the history follows that run and its reply's findings.
          yield* insertThread("draft-thread", "sent-run", "completed", 1);
          threads.replies.set("sent-run", FINDINGS_REPLY);
          const sent = yield* playbook.history(alice, { scope: "mine", limit: 10 });
          assert.strictEqual(sent.executions[0]?.status, "completed");
          const findings = yield* playbook.findings(alice, { executionId });
          assert.strictEqual(findings.state, "parsed");
          assert.deepStrictEqual(
            findings.findings.map((finding) => [finding.title, finding.severity, finding.evidence]),
            [["Session cookie lacks Secure", "high", "auth.ts:12"]],
          );

          // A chat in another project is refused.
          yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,
              runtime_mode,interaction_mode,created_at,updated_at,payload_json)
            VALUES('elsewhere','project-2','t','codex','approval-required','default','1','1','{}')`;
          assert.strictEqual(
            yield* reasonOf(
              playbook.recordInsert(alice, {
                workflowId: "SEC-01",
                commit: repository.commit,
                projectId: project,
                threadId: ThreadId.make("elsewhere"),
              }),
            ),
            "invalid-input",
          );

          // The record holds ids, versions and status only.
          const [row] = yield* sql<Record<string, unknown>>`SELECT * FROM playbook_executions`;
          assert.deepStrictEqual(Object.keys(row!).toSorted(), [
            "assessment_id",
            "commit_sha",
            "created_at",
            "execution_id",
            "pending_prompt",
            "phase_id",
            "position",
            "principal",
            "project_id",
            "run_id",
            "status",
            "thread_id",
            "updated_at",
            "workflow_id",
            "workflow_title",
            "workflow_version",
          ]);
          assert.strictEqual(row!.pending_prompt, null);
        }),
    ),
  );

  it.effect("refuses stale revisions, retired workflows and unacknowledged drafts", () =>
    withPlaybook(
      (repository) =>
        repository.publish("c1", [
          fixtureWorkflow({ id: "SEC-01" }),
          fixtureWorkflow({ id: "SEC-02", status: "draft-review" }),
          fixtureWorkflow({ id: "SEC-03", status: "deprecated", replacedBy: "SEC-01" }),
          fixtureSuite("AUDIT-01", [{ id: "a", workflowIds: ["SEC-01", "SEC-02"] }]),
        ]),
      (repository) =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          yield* configure();
          const commit = repository.commit;
          const insert = (workflowId: string, revision = commit) =>
            playbook.recordInsert(alice, {
              workflowId,
              commit: revision,
              projectId: project,
              threadId: null,
            });
          assert.strictEqual(yield* reasonOf(insert("SEC-01", "b".repeat(40))), "stale-revision");
          assert.strictEqual(yield* reasonOf(insert("SEC-02")), "draft-not-allowed");
          assert.strictEqual(yield* reasonOf(insert("SEC-03")), "retired");
          assert.strictEqual(
            yield* reasonOf(
              playbook.recordInsert(alice, {
                workflowId: "SEC-01",
                commit,
                projectId: ProjectId.make("missing"),
                threadId: null,
              }),
            ),
            "not-found",
          );
          yield* configure({ allowDraftRuns: true });
          yield* insert("SEC-02");
          const suite = { kind: "suite" as const, suiteId: "AUDIT-01" };
          assert.strictEqual(
            yield* reasonOf(playbook.startAssessment(alice, startInput(commit, suite))),
            "draft-not-allowed",
          );
          assert.strictEqual(
            yield* reasonOf(
              playbook.startAssessment(
                alice,
                startInput("b".repeat(40), suite, { acknowledgeDrafts: true }),
              ),
            ),
            "stale-revision",
          );
        }),
    ),
  );

  it.effect("refuses an assessment above the managed runtime ceiling", () =>
    withPlaybook(
      (repository) =>
        repository.publish("c1", [
          fixtureWorkflow({ id: "SEC-01" }),
          fixtureWorkflow({ id: "SEC-02" }),
        ]),
      (repository) =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          yield* configure();
          const error = yield* Effect.flip(
            playbook.startAssessment(
              alice,
              startInput(
                repository.commit,
                { kind: "selection", workflowIds: ["SEC-01", "SEC-02"] },
                { runtimeMode: "full-access" },
              ),
            ),
          );
          assert.strictEqual(error.reason, "forbidden");
        }),
      {
        schemaVersion: 1,
        organization: "Example Org",
        limits: { maxRuntimeMode: "approval-required" },
      },
    ),
  );

  it.effect("runs a suite phase by phase and waits for a person after a failure", () =>
    withPlaybook(
      (repository) =>
        repository.publish("c1", [
          fixtureWorkflow({ id: "SEC-01" }),
          fixtureWorkflow({ id: "SEC-02" }),
          fixtureSuite("AUDIT-01", [
            { id: "map", workflowIds: ["SEC-01"] },
            { id: "review", workflowIds: ["SEC-02"], dependsOn: ["map"] },
          ]),
        ]),
      (repository, threads) =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          const sql = yield* SqlClient.SqlClient;
          yield* configure();
          const started = yield* playbook.startAssessment(
            alice,
            startInput(repository.commit, { kind: "suite", suiteId: "AUDIT-01" }),
          );
          assert.strictEqual(started.total, 2);
          const { assessmentId } = started;

          yield* Queue.take(threads.launches);
          const first = threads.launched[0]!;
          assert.include(first.prompt, "Review acme/app for SEC-01.");
          assert.include(first.prompt, "Engineering Playbook SEC-01 v1.0.0");
          assert.strictEqual(first.runtimeMode, "approval-required");
          assert.deepStrictEqual(first.modelSelection, modelSelection);
          assert.strictEqual(first.projectId, project);

          // Another session cannot see or stop it.
          assert.strictEqual(
            yield* reasonOf(playbook.assessment(bob, { assessmentId })),
            "not-found",
          );
          assert.strictEqual(
            yield* reasonOf(playbook.cancelAssessment(bob, { assessmentId })),
            "not-found",
          );
          const everyone = yield* playbook.assessments(admin, { scope: "all", limit: 10 });
          assert.deepStrictEqual(
            everyone.assessments.map((entry) => [entry.assessmentId, entry.mine]),
            [[assessmentId, false]],
          );

          yield* finish(threads, first.runId, "failed");
          assert.deepStrictEqual(yield* nextChange(threads), [assessmentId, "blocked"]);
          assert.strictEqual(threads.launched.length, 1);

          yield* playbook.continueAssessment(alice, { assessmentId });
          yield* Queue.take(threads.launches);
          threads.replies.set(threads.launched[1]!.runId, FINDINGS_REPLY);
          yield* finish(threads, threads.launched[1]!.runId, "completed");
          assert.deepStrictEqual(yield* nextChange(threads), [assessmentId, "completed"]);
          const done = yield* playbook.assessment(alice, { assessmentId });
          assert.deepStrictEqual(
            done.executions.map((execution) => [
              execution.workflowId,
              execution.phaseId,
              execution.status,
            ]),
            [
              ["SEC-01", "map", "failed"],
              ["SEC-02", "review", "completed"],
            ],
          );
          assert.strictEqual(done.assessment.failed, 1);
          assert.strictEqual(done.assessment.completed, 1);
          assert.deepStrictEqual(
            done.reports.map((report) => [report.workflowId, report.state, report.findings.length]),
            [
              ["SEC-01", "none", 0],
              ["SEC-02", "parsed", 1],
            ],
          );
          const pending = yield* sql<{ readonly count: number }>`
            SELECT count(*) AS count FROM playbook_executions WHERE pending_prompt IS NOT NULL`;
          assert.strictEqual(pending[0]!.count, 0);
        }),
    ),
  );

  it.effect("cancels an assessment, stopping its runs and dropping what had not started", () =>
    withPlaybook(
      (repository) =>
        repository.publish("c1", [
          fixtureWorkflow({ id: "SEC-01" }),
          fixtureWorkflow({ id: "SEC-02" }),
          fixtureWorkflow({ id: "SEC-03", mode: "read-write" }),
        ]),
      (repository, threads) =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          const sql = yield* SqlClient.SqlClient;
          yield* configure();
          const selection = {
            kind: "selection" as const,
            workflowIds: ["SEC-01", "SEC-02", "SEC-03"],
          };
          // Runs share the project folder, so workflows that may write files take turns.
          assert.strictEqual(
            yield* reasonOf(
              playbook.startAssessment(
                alice,
                startInput(repository.commit, selection, { concurrency: 2 }),
              ),
            ),
            "invalid-input",
          );
          const started = yield* playbook.startAssessment(
            alice,
            startInput(repository.commit, selection),
          );
          const threadId = yield* Queue.take(threads.launches);
          const cancelled = yield* playbook.cancelAssessment(alice, {
            assessmentId: started.assessmentId,
          });
          assert.strictEqual(cancelled.status, "cancelled");
          assert.strictEqual(cancelled.cancelled, 2);
          assert.deepStrictEqual(threads.interrupts, [threadId]);
          // The coordinator stopped with the cancel: nothing else starts.
          yield* finish(threads, threads.launched[0]!.runId, "completed");
          assert.strictEqual(yield* Queue.size(threads.launches), 0);
          const pending = yield* sql<{ readonly count: number }>`
            SELECT count(*) AS count FROM playbook_executions WHERE pending_prompt IS NOT NULL`;
          assert.strictEqual(pending[0]!.count, 0);
          const listed = yield* playbook.assessments(alice, { scope: "mine", limit: 10 });
          assert.deepStrictEqual(
            listed.assessments.map((entry) => entry.status),
            ["cancelled"],
          );
          assert.deepStrictEqual(
            (yield* playbook.assessments(bob, { scope: "mine", limit: 10 })).assessments,
            [],
          );
        }),
    ),
  );

  it.effect("opens a reviewed pull request for a proposed change without naming who asked", () =>
    withPlaybook(
      (repository) =>
        repository.publish("c1", [fixtureWorkflow({ id: "SEC-01", status: "draft-review" })]),
      (repository) =>
        Effect.gen(function* () {
          const playbook = yield* Playbook.Playbook;
          yield* configure();
          const change = {
            kind: "update" as const,
            workflowId: "SEC-01",
            status: "approved" as const,
            bump: "minor" as const,
            note: "Reviewed against the governance checklist.",
          };
          assert.strictEqual(yield* reasonOf(playbook.proposeChange(alice, change)), "forbidden");
          const result = yield* playbook.proposeChange(admin, change);
          assert.strictEqual(result.number, 7);
          assert.match(result.branch, /^playbook\/approve-sec-01-\d{14}$/);
          const proposal = repository.proposals[0]!;
          assert.strictEqual(proposal.baseCommit, repository.commit);
          assert.strictEqual(proposal.baseBranch, "main");
          assert.deepStrictEqual(
            proposal.files.map((file) => file.path),
            ["catalog.json", "prompts/security/sec-01.md"],
          );
          assert.notInclude(proposal.body, "admin-session");
          // The library itself does not change until the pull request merges and syncs.
          const library = yield* playbook.library(admin);
          assert(library.state === "ready");
          assert.strictEqual(library.workflows[0]?.status, "draft-review");
        }),
    ),
  );
});
