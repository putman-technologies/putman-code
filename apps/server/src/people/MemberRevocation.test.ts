import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { type OrchestrationV2Command, type PersonId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as DraftTerminals from "../terminal/DraftTerminals.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as MemberRevocation from "./MemberRevocation.ts";
import * as People from "./People.ts";

const layerPeople = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-revocation-test-" })),
);

const CREATED_AT = "2026-12-28T00:00:00.000Z";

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

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("MemberRevocation", (it) => {
  it.effect("stops a member's turns and terminals where unsharing or removal ends access", () =>
    Effect.gen(function* () {
      const people = yield* People.People;
      const alpha = yield* insertProject("project-alpha");
      const beta = yield* insertProject("project-beta");
      const sam = yield* people.add({ name: "Sam" });
      yield* people.share({ personId: sam.personId, projectId: alpha });
      yield* people.share({ personId: sam.personId, projectId: beta });
      yield* insertThread("sam-alpha", alpha, sam.personId);
      yield* insertThread("sam-beta", beta, sam.personId);
      yield* insertThread("sam-beta-idle", beta, sam.personId);
      yield* insertThread("owner-beta", beta);
      yield* (yield* DraftTerminals.DraftTerminals).claim("sam-draft", sam.personId);

      const stopped: Array<string> = [];
      const closed = yield* Queue.unbounded<string>();
      const engine = {
        getThreadRecords: (threadId: string) =>
          Effect.sync(() => ({
            runs: [
              {
                status:
                  threadId.endsWith("-idle") || stopped.includes(threadId)
                    ? "interrupted"
                    : "running",
              },
            ],
          })),
        dispatch: (command: OrchestrationV2Command) =>
          Effect.sync(() => {
            if (command.type === "thread.stop") stopped.push(command.threadId);
            return { sequence: 1, storedEvents: [] };
          }),
      } as unknown as Orchestrator.OrchestratorV2["Service"];
      const terminals = {
        close: (input: { readonly threadId: string }) => Queue.offer(closed, input.threadId),
      } as unknown as TerminalManager.TerminalManager["Service"];
      const closedNext = (count: number) =>
        Effect.forEach(Array.from({ length: count }), () => Queue.take(closed)).pipe(
          Effect.map((ids) => ids.toSorted()),
        );

      yield* Effect.gen(function* () {
        yield* MemberRevocation.start;

        // Unsharing beta stops the turns and closes the terminals of Sam's threads there, and
        // the drafts Sam opened, which name no project.
        yield* people.unshare({ personId: sam.personId, projectId: beta });
        expect(yield* closedNext(3)).toEqual(["sam-beta", "sam-beta-idle", "sam-draft"]);
        expect(stopped).toEqual(["sam-beta"]);

        // Removing Sam stops the rest of theirs; the owner's threads are never touched.
        yield* people.remove(sam.personId);
        expect(yield* closedNext(4)).toEqual([
          "sam-alpha",
          "sam-beta",
          "sam-beta-idle",
          "sam-draft",
        ]);
        expect(stopped).toEqual(["sam-beta", "sam-alpha"]);
      }).pipe(
        Effect.provideService(Orchestrator.OrchestratorV2, engine),
        Effect.provideService(TerminalManager.TerminalManager, terminals),
        Effect.scoped,
      );
    }).pipe(Effect.provide(layerPeople)),
  );
});
