import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A server with people on it before teammates became part of Stoke Plus keeps them free.
  yield* sql`CREATE TABLE free_teammates (since TEXT NOT NULL)`;
  yield* sql`INSERT INTO free_teammates (since)
    SELECT MIN(created_at) FROM people WHERE removed_at IS NULL HAVING COUNT(*) > 0`;
});
