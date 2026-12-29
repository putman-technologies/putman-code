import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Append-only: a request is open until a later `solved` entry on the same thread.
  // author_person_id is NULL for the owner.
  yield* sql`CREATE TABLE help_entries (
    entry_id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('request', 'note', 'solved')),
    author_person_id TEXT,
    via TEXT NOT NULL CHECK (via IN ('person', 'agent')),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX help_entries_thread ON help_entries(thread_id, created_at)`;
  yield* sql.unsafe(`CREATE TRIGGER help_entries_deleted_thread AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
    WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
    DELETE FROM help_entries WHERE thread_id = NEW.thread_id; END`);
});
