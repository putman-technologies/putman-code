import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const tables = ["entries", "copies", "notes", "links"].map((name) => `second_brain_${name}`);

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE second_brain_notes (
    project_id TEXT NOT NULL, note_id TEXT NOT NULL, title TEXT NOT NULL, title_key TEXT NOT NULL,
    body TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(project_id, note_id), UNIQUE(project_id, title_key)
  )`;
  // target is the lowercased title or tag for note and tag links, else the thread id or file name.
  yield* sql`CREATE TABLE second_brain_links (
    project_id TEXT NOT NULL, note_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
    label TEXT NOT NULL, PRIMARY KEY(project_id, note_id, kind, target)
  )`;
  yield* sql`CREATE INDEX second_brain_link_targets ON second_brain_links(project_id, kind, target)`;
  // Copied files live outside SQLite, so removing a project's rows queues its folder for removal.
  yield* sql`CREATE TABLE second_brain_purges (project_id TEXT PRIMARY KEY NOT NULL)`;
  yield* sql.unsafe(`CREATE TRIGGER brain_purge_deleted_project AFTER UPDATE OF deleted_at ON projection_projects
    WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
    ${tables.map((table) => `DELETE FROM ${table} WHERE project_id=NEW.project_id;`).join("\n")}
    INSERT OR IGNORE INTO second_brain_purges(project_id) VALUES(NEW.project_id); END`);
  // Earlier builds kept the saved history of deleted projects.
  yield* sql`INSERT OR IGNORE INTO second_brain_purges(project_id)
    SELECT project_id FROM projection_projects WHERE deleted_at IS NOT NULL
      AND project_id IN (SELECT project_id FROM second_brain_entries UNION SELECT project_id FROM second_brain_copies)`;
  for (const table of tables)
    yield* sql.unsafe(
      `DELETE FROM ${table} WHERE project_id IN (SELECT project_id FROM second_brain_purges)`,
    );
});
