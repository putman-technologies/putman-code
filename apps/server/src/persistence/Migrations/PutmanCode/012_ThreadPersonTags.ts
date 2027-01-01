import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A chat is its starter's alone until they tag someone. viewer is a person id, or 'owner'.
  yield* sql`CREATE TABLE thread_person_tags (
    thread_id TEXT NOT NULL,
    viewer TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, viewer)
  )`;
  yield* sql.unsafe(`CREATE TRIGGER thread_tags_deleted_thread AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
    WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
    DELETE FROM thread_person_tags WHERE thread_id = NEW.thread_id; END`);
  // Chats where a member is still waiting for the owner's help stay open to the owner.
  yield* sql`INSERT INTO thread_person_tags (thread_id, viewer, created_at)
    SELECT request.thread_id, 'owner', MAX(request.created_at)
    FROM help_entries request
    WHERE request.kind = 'request' AND NOT EXISTS (
      SELECT 1 FROM help_entries solved
      WHERE solved.thread_id = request.thread_id AND solved.kind = 'solved'
        AND solved.created_at >= request.created_at
    )
    GROUP BY request.thread_id`;
});
