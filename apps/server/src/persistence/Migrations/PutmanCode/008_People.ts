import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The owner has no row. A removed member keeps theirs so their threads still name them.
  yield* sql`CREATE TABLE people (
    person_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    email TEXT,
    role TEXT NOT NULL CHECK (role = 'member'),
    created_at TEXT NOT NULL,
    removed_at TEXT
  )`;
  yield* sql`CREATE TABLE project_shares (
    project_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, person_id)
  )`;
  yield* sql`CREATE INDEX project_shares_person ON project_shares(person_id)`;
  yield* sql.unsafe(`CREATE TRIGGER people_unshare_deleted_project AFTER UPDATE OF deleted_at ON projection_projects
    WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
    DELETE FROM project_shares WHERE project_id = NEW.project_id; END`);
  // On the rows, not in signed claims, so tokens and renewal are unchanged and removing a person
  // takes effect at the next verification.
  yield* sql`ALTER TABLE auth_pairing_links ADD COLUMN person_id TEXT`;
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN person_id TEXT`;
  yield* sql`CREATE INDEX auth_sessions_person ON auth_sessions(person_id) WHERE person_id IS NOT NULL`;
});
