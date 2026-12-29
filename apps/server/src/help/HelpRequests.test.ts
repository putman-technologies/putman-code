import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  helpThreadState,
  type PersonId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as People from "../people/People.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as DirectPush from "../push/DirectPush.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HelpRequests from "./HelpRequests.ts";

const CREATED_AT = "2026-12-29T00:00:00.000Z";
const alerts: Array<{ title: string; body: string; to: PersonId | "owner"; link?: string }> = [];

const layerPeople = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-help-test-" })),
);

const recordedAlerts: DirectPush.DirectPush["Service"]["sendAlert"] = ({ alert, personId }) =>
  Effect.sync(() => {
    alerts.push({
      title: alert.title,
      body: alert.body,
      to: personId ?? "owner",
      ...(alert.data.deepLink === undefined ? {} : { link: alert.data.deepLink }),
    });
  });

// Phones that record what they are sent; everything else is the disabled service.
const layerRecordingPush = Layer.effect(
  DirectPush.DirectPush,
  DirectPush.DirectPush.pipe(
    Effect.map((disabled) => DirectPush.DirectPush.of({ ...disabled, sendAlert: recordedAlerts })),
  ),
).pipe(Layer.provide(DirectPush.layerDisabled));

const layerHelp = HelpRequests.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerRecordingPush,
      Layer.succeed(
        ServerEnvironment.ServerEnvironment,
        ServerEnvironment.ServerEnvironment.of({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("env-1")),
          getDescriptor: Effect.die("not used"),
        }),
      ),
      ServerSettings.layerTest({ ownerName: "Austin" }),
    ),
  ),
  Layer.provideMerge(layerPeople),
);

const insertThread = Effect.fn("test.insertThread")(function* (
  threadId: string,
  projectId: ProjectId,
  createdByPersonId?: PersonId,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: threadId,
    project_id: projectId,
    title: `Title of ${threadId}`,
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
  return ThreadId.make(threadId);
});

/** Lets the forked alert run. */
const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));

// The tests share one database, so each makes its own threads.
const setup = Effect.fn("test.setup")(function* (suffix: string) {
  alerts.length = 0;
  const people = yield* People.People;
  const help = yield* HelpRequests.HelpRequests;
  const project = "project-1" as ProjectId;
  const joelene = (yield* people.mutate({ operation: "add", name: "Joelene" })).personId;
  const sam = (yield* people.mutate({ operation: "add", name: "Sam" })).personId;
  const hers = yield* insertThread(`thread-hers-${suffix}`, project, joelene);
  const owners = yield* insertThread(`thread-owners-${suffix}`, project);
  return { help, joelene, sam, hers, owners };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("HelpRequests", (it) => {
  it.effect("carries a member's request, the owner's notes and the solve to the other side", () =>
    Effect.gen(function* () {
      const { help, joelene, hers } = yield* setup("a");
      const first = yield* help.stream.pipe(Stream.take(1), Stream.runCollect);

      yield* help.post({
        post: { kind: "request", threadId: hers, body: "The deploy fails" },
        author: joelene,
        via: "person",
      });
      yield* settle;
      yield* help.post({
        post: { kind: "note", threadId: hers, body: "Check STRIPE_KEY" },
        author: undefined,
        via: "person",
      });
      yield* settle;
      yield* help.post({
        post: { kind: "solved", threadId: hers },
        author: undefined,
        via: "person",
      });
      yield* settle;

      expect(alerts).toEqual([
        {
          title: "Joelene needs help",
          body: "Title of thread-hers-a: The deploy fails",
          to: "owner",
          link: "/threads/env-1/thread-hers-a",
        },
        {
          title: "Austin replied",
          body: "Title of thread-hers-a: Check STRIPE_KEY",
          to: joelene,
          link: "/threads/env-1/thread-hers-a",
        },
        {
          title: "Austin marked it solved",
          body: "Title of thread-hers-a",
          to: joelene,
          link: "/threads/env-1/thread-hers-a",
        },
      ]);
      const { entries, revision } = yield* help.entries;
      expect(revision).toBe(first[0]!.revision + 3);
      const state = helpThreadState(entries, hers);
      expect(state?.open).toBe(false);
      expect(state?.request).toMatchObject({ authorPersonId: joelene, body: "The deploy fails" });
      expect(state?.notes.map((note) => [note.authorPersonId, note.body])).toEqual([
        [undefined, "Check STRIPE_KEY"],
      ]);
      expect(state?.solved).toMatchObject({ kind: "solved", body: "" });

      // A new request opens the thread again.
      yield* help.post({
        post: { kind: "request", threadId: hers, body: "Now the tests fail" },
        author: joelene,
        via: "agent",
      });
      yield* settle;
      expect(alerts.at(-1)?.title).toBe("Joelene's agent needs help");
      expect(helpThreadState((yield* help.entries).entries, hers)).toMatchObject({
        open: true,
        earlier: 1,
        notes: [],
      });
    }).pipe(Effect.provide(layerHelp)),
  );

  it.effect("refuses what the thread's people may not do", () =>
    Effect.gen(function* () {
      const { help, joelene, sam, hers, owners } = yield* setup("b");
      const reason = (
        post: Parameters<typeof help.post>[0]["post"],
        author: PersonId | undefined,
      ) =>
        help.post({ post, author, via: "person" }).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );

      expect(yield* reason({ kind: "request", threadId: owners, body: "?" }, undefined)).toBe(
        "owner_thread",
      );
      expect(yield* reason({ kind: "request", threadId: hers, body: "?" }, undefined)).toBe(
        "not_a_party",
      );
      expect(yield* reason({ kind: "request", threadId: hers, body: "?" }, sam)).toBe(
        "not_a_party",
      );
      expect(yield* reason({ kind: "note", threadId: hers, body: "?" }, undefined)).toBe(
        "not_open",
      );
      expect(yield* reason({ kind: "solved", threadId: hers }, joelene)).toBe("not_open");
      expect(
        yield* reason({ kind: "request", threadId: ThreadId.make("missing"), body: "?" }, joelene),
      ).toBe("unknown_thread");

      yield* help.post({
        post: { kind: "request", threadId: hers, body: "Help" },
        author: joelene,
        via: "person",
      });
      expect(yield* reason({ kind: "request", threadId: hers, body: "Again" }, joelene)).toBe(
        "already_open",
      );
      // She may add notes and close it herself; nothing goes to the owner for her solve.
      yield* help.post({
        post: { kind: "note", threadId: hers, body: "More detail" },
        author: joelene,
        via: "person",
      });
      yield* help.post({
        post: { kind: "solved", threadId: hers },
        author: joelene,
        via: "person",
      });
      yield* settle;
      expect(alerts.map((alert) => alert.title)).toEqual([
        "Joelene needs help",
        "Joelene added a note",
      ]);
    }).pipe(Effect.provide(layerHelp)),
  );
});
