import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE playbook_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    config_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
  // The last catalog that passed validation, every prompt read from that same commit.
  yield* sql`CREATE TABLE playbook_snapshot (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    host TEXT NOT NULL, repository TEXT NOT NULL, ref TEXT NOT NULL, commit_sha TEXT NOT NULL,
    raw_catalog TEXT NOT NULL, warnings_json TEXT NOT NULL,
    synced_at TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE playbook_prompts (
    path TEXT PRIMARY KEY, blob_sha TEXT NOT NULL, body TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE playbook_sync_log (
    sync_id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL, outcome TEXT NOT NULL, commit_sha TEXT, code TEXT, message TEXT
  )`;
  yield* sql`CREATE TABLE playbook_favorites (
    principal TEXT NOT NULL, workflow_id TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (principal, workflow_id)
  )`;
  yield* sql`CREATE TABLE playbook_assessments (
    assessment_id TEXT PRIMARY KEY, principal TEXT NOT NULL, title TEXT NOT NULL,
    suite_id TEXT, commit_sha TEXT NOT NULL, project_id TEXT NOT NULL,
    concurrency INTEGER NOT NULL, runtime_mode TEXT NOT NULL, model_selection_json TEXT NOT NULL,
    phases_json TEXT NOT NULL, status TEXT NOT NULL,
    proceed_past_failures INTEGER NOT NULL DEFAULT 0, deadline_at TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ended_at TEXT
  )`;
  yield* sql`CREATE INDEX playbook_assessments_principal ON playbook_assessments(principal, created_at DESC)`;
  // Rows hold ids, versions and status only. A queued assessment run keeps its filled-in prompt in
  // pending_prompt until its thread starts or the assessment ends, then it is cleared.
  yield* sql`CREATE TABLE playbook_executions (
    execution_id TEXT PRIMARY KEY, principal TEXT NOT NULL,
    workflow_id TEXT NOT NULL, workflow_title TEXT NOT NULL, workflow_version TEXT NOT NULL,
    commit_sha TEXT NOT NULL, project_id TEXT NOT NULL, thread_id TEXT, run_id TEXT,
    assessment_id TEXT, phase_id TEXT, position INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    pending_prompt TEXT
  )`;
  yield* sql`CREATE INDEX playbook_executions_principal ON playbook_executions(principal, created_at DESC)`;
  yield* sql`CREATE INDEX playbook_executions_assessment ON playbook_executions(assessment_id, position)`;
  yield* sql`CREATE INDEX playbook_executions_workflow ON playbook_executions(workflow_id, created_at)`;
});
