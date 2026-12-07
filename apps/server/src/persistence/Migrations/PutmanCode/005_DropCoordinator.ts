import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The coordinator was removed. Its indexes go with their tables; its chats stay ordinary threads.
const tables = [
  "coordinator_handoffs",
  "coordinator_release_requests",
  "coordinator_playbooks",
  "coordinator_people",
  "coordinator_holds",
  "coordinator_team_settings",
  "coordinator_plan",
  "coordinator_jobs",
  "coordinator_budget_grants",
  "coordinator_audit",
];

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const table of tables) {
    yield* sql`DROP TABLE IF EXISTS ${sql(table)}`;
  }
});
