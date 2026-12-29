import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One row per merge or deploy on a chat. A deploy's row is updated as its workflow run moves
  // on. actor_person_id is NULL for the owner; payload_json holds the merge or deploy fields.
  yield* sql`CREATE TABLE ship_events (
    event_id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('merged', 'deploy')),
    actor_person_id TEXT,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX ship_events_thread ON ship_events(thread_id, created_at)`;
  yield* sql.unsafe(`CREATE TRIGGER ship_events_deleted_thread AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
    WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
    DELETE FROM ship_events WHERE thread_id = NEW.thread_id; END`);
});
