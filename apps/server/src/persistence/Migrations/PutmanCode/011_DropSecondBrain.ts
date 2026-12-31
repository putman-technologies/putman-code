import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Second Brain was removed. Triggers go first: they read its views and write its tables.
// projection_projects.second_brain_enabled stays because older builds still select and insert it,
// and the copied files in the state folder stay because an update rollback restores only SQLite.
const triggers = [
  "brain_message_id_INSERT",
  "brain_message_id_UPDATE",
  "brain_checkpoint_id_INSERT",
  "brain_checkpoint_id_UPDATE",
  "brain_enroll_message_id",
  "brain_enroll_checkpoint_id",
  "brain_purge_deleted_project",
];
const views = ["second_brain_message_sources", "second_brain_checkpoint_sources"];
const tables = [
  "second_brain_entries",
  "second_brain_copies",
  "second_brain_notes",
  "second_brain_links",
  "second_brain_purges",
];

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const trigger of triggers) {
    yield* sql`DROP TRIGGER IF EXISTS ${sql(trigger)}`;
  }
  for (const view of views) {
    yield* sql`DROP VIEW IF EXISTS ${sql(view)}`;
  }
  for (const table of tables) {
    yield* sql`DROP TABLE IF EXISTS ${sql(table)}`;
  }
});
