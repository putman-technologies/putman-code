import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PersonId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as People from "./People.ts";

// People lives in the auth layer, which also provides the stores removal revokes.
const layerPeople = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-people-test-" })),
);

const CREATED_AT = "2026-12-28T00:00:00.000Z";
const DELETED_AT = "2026-12-28T01:00:00.000Z";

const insertProject = Effect.fn("test.insertProject")(function* (projectId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: projectId,
    title: projectId,
    workspace_root: `/workspace/${projectId}`,
    scripts_json: "[]",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    deleted_at: null,
  })}`;
  return ProjectId.make(projectId);
});

const insertThread = Effect.fn("test.insertThread")(function* (
  threadId: string,
  projectId: ProjectId,
  createdByPersonId?: PersonId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: threadId,
    project_id: projectId,
    title: threadId,
    default_provider: "codex",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    payload_json: JSON.stringify({
      id: threadId,
      projectId,
      ...(createdByPersonId === undefined ? {} : { createdByPersonId }),
    }),
  })}`;
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("People", (it) => {
  it.effect("gives the owner everything and a member only what is shared with them", () =>
    Effect.gen(function* () {
      const people = yield* People.People;
      const alpha = yield* insertProject("project-alpha");
      const beta = yield* insertProject("project-beta");
      const sam = yield* people.add({ name: "Sam", email: "sam@example.com" });

      expect(yield* people.accessFor(undefined)).toEqual({ kind: "owner" });
      yield* people.share({ personId: sam.personId, projectId: alpha });
      yield* people.share({ personId: sam.personId, projectId: alpha });
      const shared = yield* people.share({ personId: sam.personId, projectId: beta });
      expect(shared.sharedProjectIds).toEqual([alpha, beta]);
      yield* people.unshare({ personId: sam.personId, projectId: beta });

      const access = yield* people.accessFor(sam.personId);
      expect(access.kind === "member" && [...access.sharedProjectIds]).toEqual([alpha]);
      const stranger = yield* people.accessFor(PersonId.make("nobody"));
      expect(stranger.kind === "member" && stranger.sharedProjectIds.size).toBe(0);
    }).pipe(Effect.provide(layerPeople)),
  );

  it.effect("shows email and shares to the owner, and names alone to members", () =>
    Effect.gen(function* () {
      const people = yield* People.People;
      const alpha = yield* insertProject("project-alpha");
      const sam = yield* people.add({ name: "Sam", email: "sam@example.com" });
      const ada = yield* people.add({ name: "Ada" });
      yield* people.share({ personId: sam.personId, projectId: alpha });
      yield* people.rename({ personId: ada.personId, name: "Ada L." });

      const owner = yield* people.directory(undefined);
      expect(owner.revision).toBe(4);
      expect(owner).not.toHaveProperty("selfPersonId");
      expect(owner.people).toEqual([
        {
          personId: sam.personId,
          name: "Sam",
          email: "sam@example.com",
          sharedProjectIds: [alpha],
        },
        { personId: ada.personId, name: "Ada L.", sharedProjectIds: [] },
      ]);
      expect(yield* people.directory(sam.personId)).toEqual({
        revision: 4,
        privateThreads: true,
        selfPersonId: sam.personId,
        people: [
          { personId: sam.personId, name: "Sam" },
          { personId: ada.personId, name: "Ada L." },
        ],
      });
    }).pipe(Effect.provide(layerPeople)),
  );

  it.effect("drops a removed member's shares and refuses changes to them", () =>
    Effect.gen(function* () {
      const people = yield* People.People;
      const alpha = yield* insertProject("project-alpha");
      const sam = yield* people.add({ name: "Sam" });
      yield* people.share({ personId: sam.personId, projectId: alpha });
      yield* people.remove(sam.personId);

      const access = yield* people.accessFor(sam.personId);
      expect(access.kind === "member" && access.sharedProjectIds.size).toBe(0);
      expect(yield* people.active(sam.personId).pipe(Effect.map((person) => person._tag))).toBe(
        "None",
      );
      for (const change of [
        people.remove(sam.personId),
        people.rename({ personId: sam.personId, name: "Samuel" }),
        people.share({ personId: sam.personId, projectId: alpha }),
      ]) {
        expect((yield* Effect.flip(change))._tag).toBe("PersonNotFoundError");
      }
      // Kept, so the threads and messages Sam left still name them.
      expect((yield* people.directory(undefined)).people).toEqual([
        { personId: sam.personId, name: "Sam", sharedProjectIds: [], removedAt: expect.anything() },
      ]);
    }).pipe(Effect.provide(layerPeople)),
  );

  it.effect("refuses to share a project that is missing or deleted, and unshares on delete", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const people = yield* People.People;
      const alpha = yield* insertProject("project-alpha");
      const sam = yield* people.add({ name: "Sam" });
      const missing = yield* people
        .share({ personId: sam.personId, projectId: ProjectId.make("project-missing") })
        .pipe(Effect.flip);
      expect(missing._tag).toBe("ShareProjectNotFoundError");

      yield* people.share({ personId: sam.personId, projectId: alpha });
      // The project store deletes by upserting the row with deleted_at set.
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
        )
        VALUES (${alpha}, 'alpha', '/workspace/alpha', '[]', ${CREATED_AT}, ${DELETED_AT}, ${DELETED_AT})
        ON CONFLICT (project_id) DO UPDATE SET deleted_at = excluded.deleted_at
      `;
      expect(yield* sql`SELECT project_id FROM project_shares`).toEqual([]);
      const deleted = yield* people
        .share({ personId: sam.personId, projectId: alpha })
        .pipe(Effect.flip);
      expect(deleted._tag).toBe("ShareProjectNotFoundError");
    }).pipe(Effect.provide(layerPeople)),
  );

  it.effect("sees only live shared projects, and threads in them; writes only to its own", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const people = yield* People.People;
      const alpha = yield* insertProject("project-alpha");
      const beta = yield* insertProject("project-beta");
      const hidden = yield* insertProject("project-hidden");
      const sam = yield* people.add({ name: "Sam" });
      yield* people.share({ personId: sam.personId, projectId: alpha });
      yield* people.share({ personId: sam.personId, projectId: beta });
      yield* insertThread("thread-owner", alpha);
      yield* insertThread("thread-sam", alpha, sam.personId);
      yield* insertThread("thread-hidden", hidden);

      expect(yield* people.viewFor(undefined)).toMatchObject({ members: new Set([sam.personId]) });
      expect([...(yield* people.memberView(sam.personId)).projectIds].toSorted()).toEqual([
        alpha,
        beta,
      ]);
      // The cache keeps a deleted project's share; the view must not.
      yield* sql`UPDATE projection_projects SET deleted_at = ${DELETED_AT} WHERE project_id = ${beta}`;
      expect([...(yield* people.memberView(sam.personId)).projectIds]).toEqual([alpha]);

      expect(
        Object.fromEntries(
          yield* people.threadOwners(["thread-owner", "thread-sam", "thread-missing"]),
        ),
      ).toEqual({
        "thread-owner": { projectId: alpha, tagRootId: "thread-owner" },
        "thread-sam": {
          projectId: alpha,
          createdByPersonId: sam.personId,
          tagRootId: "thread-sam",
        },
      });
      yield* insertThread("thread-sam-gone", alpha, sam.personId);
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${DELETED_AT} WHERE thread_id = 'thread-sam-gone'`;
      expect(yield* people.threadsOf(sam.personId)).toEqual([
        { threadId: "thread-sam", projectId: alpha },
      ]);

      const allows = (targets: People.PersonTargets) => people.allows(sam.personId, targets);
      expect(yield* allows({ projects: [alpha, undefined] })).toBe(true);
      expect(yield* allows({ projects: [beta] })).toBe(false);
      expect(yield* allows({ threads: ["thread-owner"] })).toBe(false);
      expect(yield* people.allows(undefined, { threads: ["thread-sam"] })).toBe(false);
      expect([...(yield* people.hiddenThreadIds(yield* people.viewFor(undefined)))]).toEqual([
        "thread-sam",
      ]);
      yield* people.tag(ThreadId.make("thread-owner"), sam.personId);
      yield* people.tag(ThreadId.make("thread-sam"), undefined);
      expect(yield* allows({ threads: ["thread-owner", "thread-sam"] })).toBe(true);
      expect(yield* people.allows(undefined, { threads: ["thread-sam"] })).toBe(true);
      expect(yield* people.allows(undefined, { operates: ["thread-sam"] })).toBe(false);
      yield* people.untag(ThreadId.make("thread-sam"), undefined);
      expect(yield* people.allows(undefined, { threads: ["thread-sam"] })).toBe(false);
      expect(yield* allows({ threads: ["thread-hidden"] })).toBe(false);
      expect(yield* allows({ threads: ["thread-missing"] })).toBe(false);
      expect(yield* allows({ operates: ["thread-sam", undefined] })).toBe(true);
      expect(yield* allows({ operates: ["thread-owner"] })).toBe(false);
      expect(yield* allows({ creates: ["thread-new", "thread-sam"] })).toBe(true);
      expect(yield* allows({ creates: ["thread-owner"] })).toBe(false);
    }).pipe(Effect.provide(layerPeople)),
  );

  it.effect("reports a member's own share changes after the view it read, but not renames", () =>
    Effect.gen(function* () {
      const people = yield* People.People;
      const alpha = yield* insertProject("project-alpha");
      const sam = yield* people.add({ name: "Sam" });
      const ada = yield* people.add({ name: "Ada" });
      const watched = yield* people.watchView(sam.personId);
      expect(watched.view).toMatchObject({ projectIds: new Set() });

      yield* people.rename({ personId: sam.personId, name: "Samuel" });
      yield* people.share({ personId: ada.personId, projectId: alpha });
      yield* people.share({ personId: sam.personId, projectId: alpha });
      const changes = yield* watched.changes.pipe(Stream.take(1), Stream.runCollect);
      expect(changes.map((change) => [change.personId, change.type])).toEqual([
        [sam.personId, "shared"],
      ]);
    }).pipe(Effect.provide(layerPeople), Effect.scoped),
  );

  it.effect("refuses to start when an auth table lost its person column", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP INDEX auth_sessions_person`;
      yield* sql`ALTER TABLE auth_sessions DROP COLUMN person_id`;

      const error = yield* Layer.build(Layer.fresh(People.layer)).pipe(Effect.scoped, Effect.flip);
      expect(error).toMatchObject({
        _tag: "PeopleSchemaMissingError",
        tables: ["auth_sessions"],
      });
    }).pipe(Effect.provide(layerPeople)),
  );
});
