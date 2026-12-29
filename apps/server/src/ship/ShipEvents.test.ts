import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PersonId, type ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ShipEvents from "./ShipEvents.ts";

const CREATED_AT = "2026-12-29T00:00:00.000Z";
const PROJECT = "project-1" as ProjectId;
const JOELENE = PersonId.make("joelene");
const deployWorkflow = { id: 45, name: "Deploy", file: "deploy.yml" };
const dispatched: Array<unknown> = [];
let runStatus = "in_progress";

const layerDatabase = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-ship-test-" })),
);

const layerWorkflows = Layer.succeed(ShipEvents.ShipWorkflows)({
  deployButton: (input) =>
    Effect.sync(() => {
      if (input.request.kind === "list") {
        return { kind: "list" as const, base: "main", mergeSha: null, workflows: [] };
      }
      dispatched.push(input);
      return {
        kind: "dispatched" as const,
        base: "main",
        url: "https://github.com/acme/web/actions/runs/17",
        runId: 17,
      };
    }),
  workflowRun: () =>
    Effect.sync(() => ({
      id: 17,
      runNumber: 482,
      status: runStatus,
      conclusion: runStatus === "completed" ? "success" : null,
      url: "https://github.com/acme/web/actions/runs/17",
      updatedAt: null,
    })),
});

const layerShip = ShipEvents.layerWithoutWorkflows.pipe(
  Layer.provide(Layer.mergeAll(layerWorkflows, ServerSettings.layerTest({ deployWorkflow }))),
  Layer.provideMerge(layerDatabase),
);

const insertThread = Effect.fn("test.insertThread")(function* (
  threadId: string,
  createdByPersonId?: PersonId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: threadId,
    project_id: PROJECT,
    title: `Title of ${threadId}`,
    default_provider: "codex",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    payload_json: JSON.stringify({
      id: threadId,
      projectId: PROJECT,
      ...(createdByPersonId === undefined ? {} : { createdByPersonId }),
    }),
  })}`;
  return ThreadId.make(threadId);
});

const merge = (number: number) => ({
  number,
  url: `https://github.com/acme/web/pull/${number}`,
  title: "Fix the export",
  baseBranch: "main",
  method: "squash" as const,
});

/** Lets forked work run. */
const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("ShipEvents", (it) => {
  it.effect("records a merge once, for the thread's creator or the owner only", () =>
    Effect.gen(function* () {
      const ship = yield* ShipEvents.ShipEvents;
      const hers = yield* insertThread("thread-hers-merge", JOELENE);
      const owners = yield* insertThread("thread-owners-merge");

      const first = yield* ship.recordMerge({
        input: { threadId: hers, merge: merge(1) },
        actor: JOELENE,
      });
      expect(first).toMatchObject({ kind: "merged", actorPersonId: JOELENE, projectId: PROJECT });
      // The same pull request again returns the first event.
      const again = yield* ship.recordMerge({
        input: { threadId: hers, merge: merge(1) },
        actor: undefined,
      });
      expect(again.eventId).toBe(first.eventId);
      expect(
        yield* ship
          .recordMerge({ input: { threadId: owners, merge: merge(2) }, actor: JOELENE })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "not_allowed" });
      expect(
        yield* ship
          .recordMerge({
            input: { threadId: ThreadId.make("missing"), merge: merge(3) },
            actor: undefined,
          })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "unknown_thread" });
      const events = (yield* ship.events).events.filter((event) => event.threadId === hers);
      expect(events).toHaveLength(1);
    }).pipe(Effect.provide(layerShip)),
  );

  it.effect("runs only the project's deploy workflow and follows the run until it finishes", () =>
    Effect.gen(function* () {
      const ship = yield* ShipEvents.ShipEvents;
      const hers = yield* insertThread("thread-hers-deploy", JOELENE);
      const route = { threadId: hers, projectId: PROJECT, repository: "acme/web" };
      dispatched.length = 0;
      runStatus = "in_progress";

      expect(
        yield* ship
          .deploy({
            input: { ...route, request: { kind: "run", workflowId: 46, inputs: {} } },
            actor: JOELENE,
          })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "failed" });
      expect(dispatched).toHaveLength(0);

      const result = yield* ship.deploy({
        input: { ...route, request: { kind: "run", workflowId: 45, inputs: { env: "prod" } } },
        actor: JOELENE,
      });
      expect(result).toMatchObject({
        kind: "dispatched",
        event: {
          kind: "deploy",
          actorPersonId: JOELENE,
          deploy: {
            workflowName: "Deploy",
            workflowFile: "deploy.yml",
            ref: "main",
            runId: 17,
            status: "queued",
            inputs: { env: "prod" },
          },
        },
      });
      expect(dispatched).toHaveLength(1);
      const eventId = result.kind === "dispatched" ? result.event.eventId : "";
      const deployOf = Effect.map(ship.events, (list) => {
        const event = list.events.find((current) => current.eventId === eventId);
        return event?.kind === "deploy" ? event.deploy : undefined;
      });

      yield* TestClock.adjust("15 seconds");
      yield* settle;
      expect(yield* deployOf).toMatchObject({ status: "in_progress", runNumber: 482 });

      runStatus = "completed";
      yield* TestClock.adjust("15 seconds");
      yield* settle;
      expect(yield* deployOf).toMatchObject({ status: "completed", conclusion: "success" });
    }).pipe(Effect.provide(layerShip)),
  );

  it.effect("keeps a member off threads they did not start", () =>
    Effect.gen(function* () {
      const ship = yield* ShipEvents.ShipEvents;
      const owners = yield* insertThread("thread-owners-deploy");
      expect(
        yield* ship
          .deploy({
            input: {
              threadId: owners,
              projectId: PROJECT,
              repository: "acme/web",
              request: { kind: "list" },
            },
            actor: JOELENE,
          })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "not_allowed" });
    }).pipe(Effect.provide(layerShip)),
  );

  it.effect("lists workflows without a chat for the owner only, and never runs one", () =>
    Effect.gen(function* () {
      const ship = yield* ShipEvents.ShipEvents;
      const route = { projectId: PROJECT, repository: "acme/web" };
      expect(
        yield* ship.deploy({ input: { ...route, request: { kind: "list" } }, actor: undefined }),
      ).toMatchObject({
        kind: "list",
        base: "main",
      });
      expect(
        yield* ship
          .deploy({ input: { ...route, request: { kind: "list" } }, actor: JOELENE })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "not_allowed" });
      expect(
        yield* ship
          .deploy({
            input: { ...route, request: { kind: "run", workflowId: 45, inputs: {} } },
            actor: undefined,
          })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "not_allowed" });
    }).pipe(Effect.provide(layerShip)),
  );

  it("maps GitHub run states onto the chat's", () => {
    expect(ShipEvents.deployStatusOf("completed")).toBe("completed");
    expect(ShipEvents.deployStatusOf("in_progress")).toBe("in_progress");
    expect(ShipEvents.deployStatusOf("waiting")).toBe("queued");
  });
});
