import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  type HelpError,
  helpThreadState,
  type PersonId,
  ProjectId,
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
  const project = ProjectId.make(`project-${suffix}`);
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: project,
    title: project,
    workspace_root: `/workspace/${project}`,
    scripts_json: "[]",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  })}`;
  const joelene = (yield* people.mutate({ operation: "add", name: "Joelene" })).personId;
  const sam = (yield* people.mutate({ operation: "add", name: "Sam" })).personId;
  const hers = yield* insertThread(`thread-hers-${suffix}`, project, joelene);
  const owners = yield* insertThread(`thread-owners-${suffix}`, project);
  return { people, project, help, joelene, sam, hers, owners };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("HelpRequests", (it) => {
  it.effect("carries a member's request, the owner's notes and the solve to the other side", () =>
    Effect.gen(function* () {
      const { people, project, help, joelene, hers } = yield* setup("a");
      yield* people.share({ personId: joelene, projectId: project });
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

  it.effect("shares the whole thread with whoever is tagged, until its starter untags them", () =>
    Effect.gen(function* () {
      const { people, project, help, joelene, sam, hers, owners } = yield* setup("c");
      const sees = (threadId: ThreadId, viewer: PersonId | undefined) =>
        people.allows(viewer, { threads: [threadId] });
      const ask = (
        threadId: ThreadId,
        author: PersonId | undefined,
        to: ReadonlyArray<PersonId | null>,
      ) =>
        help.post({ post: { kind: "request", threadId, body: "Look", to }, author, via: "person" });
      const reason = <A, R>(effect: Effect.Effect<A, HelpError, R>) =>
        effect.pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );

      expect(yield* reason(ask(owners, undefined, [joelene]))).toBe("not_shared");
      yield* people.share({ personId: joelene, projectId: project });
      yield* people.share({ personId: sam, projectId: project });
      expect(yield* sees(owners, joelene)).toBe(false);
      yield* ask(owners, undefined, [joelene]);
      yield* settle;
      expect(alerts.map(({ title, to }) => [title, to])).toEqual([["Austin tagged you", joelene]]);
      expect(yield* sees(owners, joelene)).toBe(true);
      expect(yield* sees(owners, sam)).toBe(false);

      // Someone tagged may answer, but neither share the thread further nor end the sharing.
      yield* help.post({
        post: { kind: "note", threadId: owners, body: "Looking" },
        author: joelene,
        via: "person",
      });
      expect(yield* reason(ask(owners, joelene, [sam]))).toBe("not_a_party");
      expect(
        yield* reason(help.untag({ tag: { threadId: owners, person: joelene }, author: joelene })),
      ).toBe("not_a_party");

      // Tagging again while a request is open adds a note and the new person.
      expect((yield* ask(owners, undefined, [sam])).kind).toBe("note");
      yield* settle;
      expect(alerts.slice(1).map(({ title, to }) => [title, to])).toEqual([
        ["Joelene replied", "owner"],
        ["Austin added a note", joelene],
        ["Austin tagged you", sam],
      ]);
      expect((yield* help.entries).tags).toEqual(
        expect.arrayContaining([
          { threadId: owners, person: joelene },
          { threadId: owners, person: sam },
        ]),
      );

      // Solving keeps the thread shared; only its starter's untag ends that.
      yield* help.post({
        post: { kind: "solved", threadId: owners },
        author: undefined,
        via: "person",
      });
      expect(yield* sees(owners, joelene)).toBe(true);
      yield* help.untag({ tag: { threadId: owners, person: joelene }, author: undefined });
      expect(yield* sees(owners, joelene)).toBe(false);
      expect(yield* sees(owners, sam)).toBe(true);
      yield* people.remove(sam);
      expect((yield* help.entries).tags?.filter(({ threadId }) => threadId === owners)).toEqual([]);

      // Asking the owner for help shares a member's thread with them.
      expect(yield* sees(hers, undefined)).toBe(false);
      yield* help.post({
        post: { kind: "request", threadId: hers, body: "Stuck" },
        author: joelene,
        via: "agent",
      });
      expect(yield* sees(hers, undefined)).toBe(true);

      // With nobody tagged any more she can still ask again, and close the request.
      yield* help.untag({ tag: { threadId: hers, person: null }, author: joelene });
      yield* help.post({
        post: { kind: "request", threadId: hers, body: "Still stuck" },
        author: joelene,
        via: "agent",
      });
      expect(yield* sees(hers, undefined)).toBe(true);
      yield* help.untag({ tag: { threadId: hers, person: null }, author: joelene });
      yield* help.post({
        post: { kind: "solved", threadId: hers },
        author: joelene,
        via: "person",
      });

      // A tag outlives the project's share, but its alerts do not.
      yield* ask(owners, undefined, [joelene]);
      yield* settle;
      alerts.length = 0;
      yield* people.unshare({ personId: joelene, projectId: project });
      yield* help.post({
        post: { kind: "note", threadId: owners, body: "Private" },
        author: undefined,
        via: "person",
      });
      yield* settle;
      expect(alerts).toEqual([]);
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
        "not_a_party",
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
