// oxlint-disable effecttsgo/node-builtin-import -- the fake Firebase and Apple keys need real RSA and EC keys
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, PersonId, ThreadId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import { ApnsTransport, type ApnsRequest } from "./ApnsSender.ts";
import * as DirectPush from "./DirectPush.ts";

const { privateKey } = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const serviceAccountJson = JSON.stringify({
  type: "service_account",
  project_id: "putmancode-test",
  client_email: "firebase-adminsdk@putmancode-test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});

const apnsKeyPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const apnsKeyPem = apnsKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

/** A stand-in for Apple: records alerts and answers 410 for tokens it calls unregistered. */
function fakeApple(
  options: {
    readonly unregistered?: ReadonlySet<string>;
    /** Told about each alert Apple accepts, for alerts sent from a background timer. */
    readonly onSent?: (request: ApnsRequest) => Effect.Effect<unknown>;
    /** Runs before Apple answers, so a test can hold a request in flight. */
    readonly beforeAnswer?: (request: ApnsRequest) => Effect.Effect<unknown>;
  } = {},
) {
  const sent: ApnsRequest[] = [];
  const transport = ApnsTransport.of({
    post: (request) =>
      Effect.gen(function* () {
        yield* options.beforeAnswer?.(request) ?? Effect.void;
        const token = decodeURIComponent(request.path.replace("/3/device/", ""));
        if (options.unregistered?.has(token)) {
          return { status: 410, body: JSON.stringify({ reason: "Unregistered" }) };
        }
        sent.push(request);
        yield* options.onSent?.(request) ?? Effect.void;
        return { status: 200, body: "" };
      }),
  });
  return { sent, transport };
}

interface SentMessage {
  readonly token: string;
  readonly notification: { readonly title: string; readonly body: string };
  readonly data: Record<string, string>;
}

/** A stand-in for Google: issues tokens, records sends, and can call a token unregistered. */
function fakeGoogle(options: { readonly unregistered?: ReadonlySet<string> } = {}) {
  const sent: SentMessage[] = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      if (request.url === "https://oauth2.googleapis.com/token") {
        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ access_token: "access-1", expires_in: 3600 })),
        );
      }
      expect(request.url).toBe(
        "https://fcm.googleapis.com/v1/projects/putmancode-test/messages:send",
      );
      expect(request.headers.authorization).toBe("Bearer access-1");
      const body = request.body;
      const text = body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : String(body);
      const { message } = JSON.parse(text) as { message: SentMessage };
      if (options.unregistered?.has(message.token)) {
        return HttpClientResponse.fromWeb(
          request,
          new Response(
            JSON.stringify({
              error: {
                status: "NOT_FOUND",
                details: [
                  {
                    "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                    errorCode: "UNREGISTERED",
                  },
                ],
              },
            }),
            { status: 404 },
          ),
        );
      }
      sent.push(message);
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify({ name: "projects/putmancode-test/messages/1" })),
      );
    }),
  );
  return { sent, client };
}

function activity(
  phase: RelayAgentActivityState["phase"],
  thread = "thread-1",
): RelayAgentActivityState {
  return {
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make(thread),
    projectTitle: "Stoke",
    threadTitle: "Fix Android notifications",
    phase,
    headline: phase === "completed" ? "Agent finished" : "Agent is working",
    modelTitle: "Claude",
    // it.effect runs on TestClock, which starts at the epoch, so this time is fresh.
    updatedAt: "1970-01-01T00:00:00.000Z",
    deepLink: "/threads/env-1/thread-1",
  };
}

const makeService = (
  client: HttpClient.HttpClient,
  apple: ApnsTransport["Service"] = fakeApple().transport,
) =>
  Effect.gen(function* () {
    const { service, syncLiveActivities } = yield* DirectPush.makeWithLiveActivitySync;
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const pushDir = path.join(config.stateDir, "push");
    const installKey = fs
      .makeDirectory(pushDir, { recursive: true })
      .pipe(
        Effect.andThen(
          fs.writeFileString(path.join(pushDir, "fcm-service-account.json"), serviceAccountJson),
        ),
      );
    const installAppleKey = fs
      .makeDirectory(pushDir, { recursive: true })
      .pipe(
        Effect.andThen(fs.writeFileString(path.join(pushDir, "AuthKey_ABCDE12345.p8"), apnsKeyPem)),
      );
    const readDevices = fs
      .readFileString(path.join(pushDir, "devices.json"))
      .pipe(Effect.map((text) => JSON.parse(text) as { devices: Array<{ token: string }> }));
    return { service, installKey, installAppleKey, readDevices, syncLiveActivities };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, client),
        Layer.succeed(ApnsTransport, apple),
        ServerConfig.layerTest(process.cwd(), { prefix: "direct-push-test-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

const register = (service: DirectPush.DirectPush["Service"], token: string) =>
  service.registerDevice({ token, platform: "android", label: "Pixel" });

const registerIphone = (
  service: DirectPush.DirectPush["Service"],
  token: string,
  apnsEnvironment: "production" | "development" = "production",
) =>
  service.registerDevice({
    token,
    platform: "ios",
    appId: "com.putmantechnologies.putmancode",
    apnsEnvironment,
    label: "iPhone",
  });

function decodeJwtPart(part: string | undefined): Record<string, unknown> {
  return JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
}

describe("DirectPush", () => {
  it.effect("stays off until a key is installed and a phone registers", () =>
    Effect.gen(function* () {
      const google = fakeGoogle();
      const { service, installKey } = yield* makeService(google.client);
      expect(yield* service.isActive).toBe(false);
      expect(yield* register(service, "phone-1")).toEqual({ pushAvailable: false });
      expect(yield* service.isActive).toBe(false);
      expect((yield* service.sendTest({ token: "phone-1" })).sent).toBe(false);

      yield* installKey;
      expect(yield* register(service, "phone-1")).toEqual({ pushAvailable: true });
      expect(yield* service.isActive).toBe(true);
      expect(yield* service.sendTest({ token: "phone-1" })).toEqual({ sent: true });
      expect(google.sent.map((message) => message.data.putman_kind)).toEqual(["test"]);
    }).pipe(Effect.scoped),
  );

  it.effect("alerts every phone once when a running chat finishes", () =>
    Effect.gen(function* () {
      const google = fakeGoogle();
      const { service, installKey } = yield* makeService(google.client);
      yield* installKey;
      yield* register(service, "phone-1");
      yield* register(service, "phone-2");
      const threadId = ThreadId.make("thread-1");

      yield* service.publishThreadState({ threadId, state: activity("running") });
      expect(google.sent).toEqual([]);
      const completed = activity("completed");
      yield* service.publishThreadState({ threadId, state: completed });
      yield* service.publishThreadState({ threadId, state: completed });

      expect(google.sent.map((message) => message.token).toSorted()).toEqual([
        "phone-1",
        "phone-2",
      ]);
      expect(google.sent[0]?.notification).toEqual({
        title: "Fix Android notifications",
        body: "Agent finished · Stoke",
      });
      expect(google.sent[0]?.data.deepLink).toBe("/threads/env-1/thread-1");
    }).pipe(Effect.scoped),
  );

  it.effect("forgets a phone Firebase calls unregistered, and unregistering removes it", () =>
    Effect.gen(function* () {
      const google = fakeGoogle({ unregistered: new Set(["old-phone"]) });
      const { service, installKey, readDevices } = yield* makeService(google.client);
      yield* installKey;
      yield* register(service, "old-phone");
      yield* register(service, "phone-1");
      const threadId = ThreadId.make("thread-1");
      yield* service.publishThreadState({ threadId, state: activity("running") });
      yield* service.publishThreadState({ threadId, state: activity("completed") });

      expect((yield* readDevices).devices.map((device) => device.token)).toEqual(["phone-1"]);
      yield* service.unregisterDevice({ token: "phone-1" });
      expect((yield* readDevices).devices).toEqual([]);
      expect(yield* service.isActive).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("sends iPhone alerts to Apple once an Apple push key is installed", () =>
    Effect.gen(function* () {
      const apple = fakeApple();
      const { service, installAppleKey } = yield* makeService(fakeGoogle().client, apple.transport);
      expect(yield* registerIphone(service, "iphone-1")).toEqual({ pushAvailable: false });
      expect(yield* service.isActive).toBe(false);
      expect(yield* service.sendTest({ token: "iphone-1" })).toEqual({
        sent: false,
        reason: "This server has no Apple push key yet, so it can't send notifications to iPhones.",
      });

      yield* installAppleKey;
      expect(yield* registerIphone(service, "iphone-1")).toEqual({ pushAvailable: true });
      expect(yield* service.isActive).toBe(true);
      expect(yield* service.sendTest({ token: "iphone-1" })).toEqual({ sent: true });

      const request = apple.sent[0];
      expect(request?.origin).toBe("https://api.push.apple.com");
      expect(request?.path).toBe("/3/device/iphone-1");
      expect(request?.headers["apns-topic"]).toBe("com.putmantechnologies.putmancode");
      expect(request?.headers["apns-push-type"]).toBe("alert");
      expect(request?.headers["apns-collapse-id"]).toBe("putman-test");
      expect(JSON.parse(request?.body ?? "{}")).toMatchObject({
        aps: { alert: { title: "Stoke notifications work" }, sound: "default" },
        body: { putman_kind: "test" },
      });

      // The provider token is an ES256 JWT from the key named in the file, for the PutmanCode team.
      const jwt = request?.headers.authorization?.replace("bearer ", "") ?? "";
      const [header, claims, signature] = jwt.split(".");
      expect(decodeJwtPart(header)).toEqual({ alg: "ES256", kid: "ABCDE12345" });
      expect(decodeJwtPart(claims)).toMatchObject({ iss: "2NZKUVA6F5" });
      expect(
        NodeCrypto.verify(
          "sha256",
          Buffer.from(`${header}.${claims}`),
          { key: apnsKeyPair.publicKey, dsaEncoding: "ieee-p1363" },
          Buffer.from(signature ?? "", "base64url"),
        ),
      ).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("alerts Android phones and iPhones together, each through its own service", () =>
    Effect.gen(function* () {
      const google = fakeGoogle();
      const apple = fakeApple();
      const { service, installKey, installAppleKey } = yield* makeService(
        google.client,
        apple.transport,
      );
      yield* installKey;
      yield* installAppleKey;
      yield* register(service, "phone-1");
      yield* registerIphone(service, "iphone-dev", "development");
      const threadId = ThreadId.make("thread-1");
      yield* service.publishThreadState({ threadId, state: activity("running") });
      yield* service.publishThreadState({ threadId, state: activity("completed") });

      expect(google.sent.map((message) => message.token)).toEqual(["phone-1"]);
      expect(apple.sent.map((request) => request.origin)).toEqual([
        "https://api.sandbox.push.apple.com",
      ]);
      expect(apple.sent[0]?.headers["apns-collapse-id"]).toBe("agent-alert:thread-1");
      expect(JSON.parse(apple.sent[0]?.body ?? "{}")).toMatchObject({
        aps: { alert: { title: "Fix Android notifications", body: "Agent finished · Stoke" } },
        body: { deepLink: "/threads/env-1/thread-1", threadId: "thread-1" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("forgets an iPhone Apple calls unregistered", () =>
    Effect.gen(function* () {
      const apple = fakeApple({ unregistered: new Set(["old-iphone"]) });
      const { service, installAppleKey, readDevices } = yield* makeService(
        fakeGoogle().client,
        apple.transport,
      );
      yield* installAppleKey;
      yield* registerIphone(service, "old-iphone");
      yield* registerIphone(service, "iphone-1");
      const threadId = ThreadId.make("thread-1");
      yield* service.publishThreadState({ threadId, state: activity("running") });
      yield* service.publishThreadState({ threadId, state: activity("completed") });

      expect((yield* readDevices).devices.map((device) => device.token)).toEqual(["iphone-1"]);
      expect(apple.sent.map((request) => request.path)).toEqual(["/3/device/iphone-1"]);
    }).pipe(Effect.scoped),
  );

  // PutmanCode: phone alerts wait while the owner is using PutmanCode on a computer.
  describe("while PutmanCode is in use on a computer", () => {
    const publish = (
      service: DirectPush.DirectPush["Service"],
      thread: string,
      phase: RelayAgentActivityState["phase"] | null,
    ) =>
      service.publishThreadState({
        threadId: ThreadId.make(thread),
        state: phase === null ? null : activity(phase, thread),
      });
    const finish = (service: DirectPush.DirectPush["Service"], thread: string) =>
      Effect.gen(function* () {
        yield* publish(service, thread, "running");
        yield* publish(service, thread, "completed");
      });
    const collapseIds = (sent: ReadonlyArray<ApnsRequest>) =>
      sent.map((request) => request.headers["apns-collapse-id"]);
    const iphoneService = (apple: ReturnType<typeof fakeApple>) =>
      Effect.gen(function* () {
        const { service, installAppleKey } = yield* makeService(
          fakeGoogle().client,
          apple.transport,
        );
        yield* installAppleKey;
        yield* registerIphone(service, "iphone-1");
        return service;
      });

    it.effect("holds phone alerts, and sends them when the window goes idle", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const service = yield* iphoneService(apple);

        yield* service.reportDeskPresence({ clientId: "mac-window", active: true });
        yield* finish(service, "thread-1");
        expect(apple.sent).toEqual([]);
        // A test alert is asked for on purpose, so it still goes out.
        expect(yield* service.sendTest({ token: "iphone-1" })).toEqual({ sent: true });

        // Leaving the window sends the held alert at once: delayed, not dropped.
        yield* service.reportDeskPresence({ clientId: "mac-window", active: false });
        expect(collapseIds(apple.sent)).toEqual(["putman-test", "agent-alert:thread-1"]);
        yield* finish(service, "thread-2");
        expect(collapseIds(apple.sent)).toEqual([
          "putman-test",
          "agent-alert:thread-1",
          "agent-alert:thread-2",
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps holding alerts while any window is in use", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const service = yield* iphoneService(apple);

        yield* service.reportDeskPresence({ clientId: "mac-window", active: true });
        yield* service.reportDeskPresence({ clientId: "laptop-browser", active: false });
        yield* finish(service, "thread-1");
        expect(apple.sent).toEqual([]);
      }).pipe(Effect.scoped),
    );

    it.effect("sends held alerts when the computer stops reporting", () =>
      Effect.gen(function* () {
        const delivered = yield* Deferred.make<void>();
        const apple = fakeApple({ onSent: () => Deferred.succeed(delivered, undefined) });
        const service = yield* iphoneService(apple);

        yield* service.reportDeskPresence({ clientId: "mac-window", active: true });
        yield* finish(service, "thread-1");
        // The window still reports in use every 30 seconds, so its report keeps counting.
        yield* TestClock.adjust("60 seconds");
        yield* service.reportDeskPresence({ clientId: "mac-window", active: true });
        yield* TestClock.adjust("89 seconds");
        expect(apple.sent).toEqual([]);

        // The laptop slept or lost its connection, so its last report runs out.
        yield* TestClock.adjust("2 seconds");
        yield* Deferred.await(delivered);
        expect(collapseIds(apple.sent)).toEqual(["agent-alert:thread-1"]);
      }).pipe(Effect.scoped),
    );

    it.effect("drops a held alert whose chat was answered, settled or opened meanwhile", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const service = yield* iphoneService(apple);
        yield* service.reportDeskPresence({ clientId: "mac-window", active: true });

        // Answered: the approval was given, so the agent runs again.
        yield* publish(service, "answered", "running");
        yield* publish(service, "answered", "waiting_for_approval");
        yield* publish(service, "answered", "running");
        // Settled: the result was dismissed, so the chat has no live state.
        yield* finish(service, "settled");
        yield* publish(service, "settled", null);
        // Opened: the chat was viewed on the computer after it finished.
        yield* finish(service, "opened");
        yield* service.noteThreadVisit({
          threadId: ThreadId.make("opened"),
          lastVisitedAt: "1970-01-01T00:00:00.000Z",
        });
        // Opened before its completion was published, which waits a few seconds to confirm.
        yield* publish(service, "opened-first", "running");
        yield* service.noteThreadVisit({
          threadId: ThreadId.make("opened-first"),
          lastVisitedAt: "1970-01-01T00:00:00.000Z",
        });
        yield* publish(service, "opened-first", "completed");
        // Still waiting on the person, so it goes out.
        yield* publish(service, "waiting", "running");
        yield* publish(service, "waiting", "waiting_for_input");

        yield* service.reportDeskPresence({ clientId: "mac-window", active: false });
        expect(collapseIds(apple.sent)).toEqual(["agent-alert:waiting"]);
      }).pipe(Effect.scoped),
    );

    it.effect("sends one alert per chat, and one summary for many chats", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const service = yield* iphoneService(apple);
        yield* service.reportDeskPresence({ clientId: "mac-window", active: true });

        // The chat asked for input, then finished: only its latest news goes out.
        yield* publish(service, "thread-1", "running");
        yield* publish(service, "thread-1", "waiting_for_input");
        yield* publish(service, "thread-1", "completed");
        yield* service.reportDeskPresence({ clientId: "mac-window", active: false });
        expect(collapseIds(apple.sent)).toEqual(["agent-alert:thread-1"]);
        expect(JSON.parse(apple.sent[0]?.body ?? "{}")).toMatchObject({
          aps: { alert: { body: "Agent finished · Stoke" } },
        });

        yield* service.reportDeskPresence({ clientId: "mac-window", active: true });
        for (const thread of ["a", "b", "c", "d"]) yield* finish(service, thread);
        yield* service.reportDeskPresence({ clientId: "mac-window", active: false });
        expect(collapseIds(apple.sent)).toEqual(["agent-alert:thread-1", "agent-alert-summary"]);
        expect(JSON.parse(apple.sent[1]?.body ?? "{}")).toMatchObject({
          aps: { alert: { title: "4 chats finished" } },
          body: { putman_kind: "agent_alert", count: "4" },
        });
      }).pipe(Effect.scoped),
    );
  });

  describe("Live Activities", () => {
    const LINK = "putmancode:///?liveActivity=env-1";
    const IPHONE = "iphone-1";
    interface LivePush {
      readonly token: string;
      readonly topic: string | undefined;
      readonly priority: string | undefined;
      readonly aps: Record<string, unknown>;
    }
    const livePushes = (sent: ReadonlyArray<ApnsRequest>): Array<LivePush> =>
      sent
        .filter((request) => request.headers["apns-push-type"] === "liveactivity")
        .map((request) => ({
          token: decodeURIComponent(request.path.replace("/3/device/", "")),
          topic: request.headers["apns-topic"],
          priority: request.headers["apns-priority"],
          aps: (JSON.parse(request.body) as { aps: Record<string, unknown> }).aps,
        }));
    const events = (sent: ReadonlyArray<ApnsRequest>) =>
      livePushes(sent).map((push) => `${String(push.aps.event)}:${push.token}`);
    const cardProps = (push: LivePush | undefined) =>
      JSON.parse((push?.aps["content-state"] as { props: string } | undefined)?.props ?? "{}") as {
        readonly title: string;
        readonly subtitle: string;
        readonly activeCount: number;
        readonly activities: ReadonlyArray<{ readonly status: string }>;
      };
    const registerLive = (
      service: DirectPush.DirectPush["Service"],
      startToken: string | undefined = "start-1",
      token: string = IPHONE,
    ) =>
      service.registerDevice({
        token,
        platform: "ios",
        appId: "com.putmantechnologies.putmancode",
        apnsEnvironment: "production",
        label: "iPhone",
        liveActivities: {
          link: LINK,
          title: "VPS",
          ...(startToken === undefined ? {} : { startToken }),
        },
      });
    const report = (
      service: DirectPush.DirectPush["Service"],
      activities: ReadonlyArray<{ readonly activityId: string; readonly pushToken?: string }>,
    ) => service.reportLiveActivities({ deviceToken: IPHONE, activities });
    const publish = (
      service: DirectPush.DirectPush["Service"],
      thread: string,
      phase: RelayAgentActivityState["phase"] | null,
    ) =>
      service.publishThreadState({
        threadId: ThreadId.make(thread),
        state: phase === null ? null : activity(phase, thread),
      });
    const liveService = (apple: ReturnType<typeof fakeApple>) =>
      Effect.gen(function* () {
        const made = yield* makeService(fakeGoogle().client, apple.transport);
        yield* made.installAppleKey;
        // Each call then waits for the background card sync it set off, as if Apple answered at once.
        const settled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.tap(effect, () => made.syncLiveActivities);
        const service: DirectPush.DirectPush["Service"] = {
          ...made.service,
          registerDevice: (input) => settled(made.service.registerDevice(input)),
          reportLiveActivities: (input) => settled(made.service.reportLiveActivities(input)),
          reportDeskPresence: (input) => settled(made.service.reportDeskPresence(input)),
          publishThreadState: (input) => settled(made.service.publishThreadState(input)),
        };
        return { ...made, raw: made.service, service };
      });
    const alertTokens = (sent: ReadonlyArray<ApnsRequest>) =>
      sent
        .filter((request) => request.headers["apns-push-type"] === "alert")
        .map((request) => decodeURIComponent(request.path.replace("/3/device/", "")));

    it.effect("sends alerts while Apple is slow to take a card push", () =>
      Effect.gen(function* () {
        const inFlight = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        const apple = fakeApple({
          beforeAnswer: (request) =>
            request.headers["apns-push-type"] === "liveactivity"
              ? Deferred.succeed(inFlight, undefined).pipe(Effect.andThen(Deferred.await(gate)))
              : Effect.void,
        });
        const { raw } = yield* liveService(apple);
        yield* registerLive(raw);
        yield* publish(raw, "thread-1", "running");
        yield* Deferred.await(inFlight);
        // The card's start is still waiting on Apple; the approval alert goes out anyway.
        yield* publish(raw, "thread-2", "waiting_for_approval");
        expect(alertTokens(apple.sent)).toEqual([IPHONE]);
        yield* Deferred.succeed(gate, undefined);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps a card's new token when Apple drops the old one", () =>
      Effect.gen(function* () {
        const inFlight = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        const apple = fakeApple({
          unregistered: new Set(["old-token"]),
          beforeAnswer: (request) =>
            request.path.endsWith("/old-token")
              ? Deferred.succeed(inFlight, undefined).pipe(Effect.andThen(Deferred.await(gate)))
              : Effect.void,
        });
        const { raw, readDevices, syncLiveActivities } = yield* liveService(apple);
        yield* registerLive(raw);
        yield* publish(raw, "thread-1", "running");
        yield* report(raw, [{ activityId: "card-a", pushToken: "old-token" }]);
        yield* Deferred.await(inFlight);
        // iOS hands the phone a new token while the old one's update is out.
        yield* report(raw, [{ activityId: "card-a", pushToken: "new-token" }]);
        yield* Deferred.succeed(gate, undefined);
        yield* syncLiveActivities;
        const stored = (yield* readDevices).devices as Array<{
          liveActivityCards?: ReadonlyArray<{ activityId: string; pushToken?: string }>;
        }>;
        expect(stored[0]?.liveActivityCards).toMatchObject([
          { activityId: "card-a", pushToken: "new-token" },
        ]);
        expect(events(apple.sent)).toEqual(["start:start-1", "update:new-token"]);
      }).pipe(Effect.scoped),
    );

    it.effect("starts no second card while the first is unreported, even across work", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const { service } = yield* liveService(apple);
        yield* registerLive(service);
        yield* publish(service, "thread-1", "running");
        yield* publish(service, "thread-1", "completed");
        yield* publish(service, "thread-2", "running");
        expect(events(apple.sent)).toEqual(["start:start-1"]);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps the result up for five minutes from when the work finished", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const { service } = yield* liveService(apple);
        yield* registerLive(service);
        yield* publish(service, "thread-1", "running");
        yield* report(service, [{ activityId: "card-a", pushToken: "card-token" }]);
        yield* TestClock.adjust("290 seconds");
        yield* publish(service, "thread-1", "completed");
        yield* TestClock.adjust("280 seconds");
        yield* publish(service, "unrelated", null);
        expect(events(apple.sent).filter((event) => event.startsWith("end"))).toEqual([]);
        yield* TestClock.adjust("1 minute");
        yield* publish(service, "unrelated", null);
        expect(events(apple.sent).filter((event) => event.startsWith("end"))).toEqual([
          "end:card-token",
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps the phone's card when its alert token changes", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const { service, readDevices } = yield* liveService(apple);
        yield* registerLive(service);
        yield* publish(service, "thread-1", "running");
        yield* report(service, [{ activityId: "card-a", pushToken: "card-token" }]);
        yield* registerLive(service, "start-1", "iphone-2");
        yield* publish(service, "thread-2", "running");
        expect(events(apple.sent)).toEqual([
          "start:start-1",
          "update:card-token",
          "update:card-token",
        ]);
        const stored = (yield* readDevices).devices as Array<{
          token: string;
          liveActivityCards?: unknown;
        }>;
        expect(stored.find((device) => device.token === "iphone-2")?.liveActivityCards).toEqual([
          expect.objectContaining({ activityId: "card-a" }),
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("starts a card when agents start working and keeps the reported card current", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const { service } = yield* liveService(apple);
        expect(yield* registerLive(service)).toEqual({ pushAvailable: true, liveActivities: true });

        yield* publish(service, "thread-1", "running");
        const [start] = livePushes(apple.sent);
        expect(start).toMatchObject({
          token: "start-1",
          topic: "com.putmantechnologies.putmancode.push-type.liveactivity",
          priority: "10",
        });
        expect(start?.aps).toMatchObject({
          event: "start",
          "attributes-type": "LiveActivityAttributes",
          attributes: { url: LINK },
          alert: { title: "VPS", body: "Working · Fix Android notifications" },
        });
        expect(cardProps(start)).toMatchObject({ title: "VPS", activeCount: 1 });

        // Until the phone reports the card, more news starts no second one.
        yield* publish(service, "thread-2", "running");
        expect(events(apple.sent)).toEqual(["start:start-1"]);

        expect(yield* report(service, [{ activityId: "card-a", pushToken: "card-token" }])).toEqual(
          { liveActivities: true },
        );
        expect(events(apple.sent)).toEqual(["start:start-1", "update:card-token"]);
        expect(cardProps(livePushes(apple.sent)[1]).activeCount).toBe(2);

        // A chat needing approval is news; another chat starting work is routine.
        yield* publish(service, "thread-1", "waiting_for_approval");
        yield* publish(service, "thread-3", "running");
        const [, , approval, routine] = livePushes(apple.sent);
        expect(approval?.priority).toBe("10");
        expect(cardProps(approval).activities[0]?.status).toBe("Approval");
        expect(routine?.priority).toBe("5");
        // An unchanged state sends nothing.
        yield* publish(service, "thread-3", "running");
        expect(livePushes(apple.sent)).toHaveLength(4);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "shows the result for a few minutes after the work finishes, then ends the card",
      () =>
        Effect.gen(function* () {
          const apple = fakeApple();
          const { service, readDevices } = yield* liveService(apple);
          yield* registerLive(service);
          yield* publish(service, "thread-1", "running");
          yield* report(service, [{ activityId: "card-a", pushToken: "card-token" }]);
          yield* publish(service, "thread-1", "completed");
          const done = livePushes(apple.sent).at(-1);
          expect(done?.aps.event).toBe("update");
          expect(cardProps(done)).toMatchObject({
            activeCount: 0,
            subtitle: "Agent work completed",
          });

          yield* TestClock.adjust("6 minutes");
          // Any news waits for the check the clock just ran, then checks again.
          yield* publish(service, "unrelated", null);
          const pushes = livePushes(apple.sent);
          expect(pushes.filter((push) => push.aps.event === "end")).toHaveLength(1);
          expect(pushes.at(-1)?.aps).toMatchObject({ event: "end" });
          expect(pushes.at(-1)?.aps["dismissal-date"]).toEqual(expect.any(Number));
          const stored = (yield* readDevices).devices as Array<{ liveActivityCards?: unknown }>;
          expect(stored[0]?.liveActivityCards).toEqual([]);
          // New work after that starts a new card.
          yield* publish(service, "thread-2", "running");
          expect(events(apple.sent).filter((event) => event.startsWith("start"))).toHaveLength(2);
        }).pipe(Effect.scoped),
    );

    it.effect("starts the card only once the owner leaves the computer", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const { service } = yield* liveService(apple);
        yield* registerLive(service);
        yield* service.reportDeskPresence({ clientId: "mac-window", active: true });
        yield* publish(service, "thread-1", "running");
        expect(livePushes(apple.sent)).toEqual([]);

        yield* service.reportDeskPresence({ clientId: "mac-window", active: false });
        expect(events(apple.sent)).toEqual(["start:start-1"]);
      }).pipe(Effect.scoped),
    );

    it.effect("starts no new card after the person removes it, until the next work", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const { service } = yield* liveService(apple);
        yield* registerLive(service);
        yield* publish(service, "thread-1", "running");
        yield* report(service, [{ activityId: "card-a", pushToken: "card-token" }]);
        yield* report(service, []);
        yield* publish(service, "thread-2", "running");
        expect(events(apple.sent)).toEqual(["start:start-1", "update:card-token"]);

        yield* publish(service, "thread-1", "completed");
        yield* publish(service, "thread-2", "completed");
        yield* publish(service, "thread-3", "running");
        expect(events(apple.sent)).toEqual(["start:start-1", "update:card-token", "start:start-1"]);
      }).pipe(Effect.scoped),
    );

    it.effect("forgets a card Apple no longer knows and starts no other during that work", () =>
      Effect.gen(function* () {
        const apple = fakeApple({ unregistered: new Set(["card-token"]) });
        const { service, readDevices } = yield* liveService(apple);
        yield* registerLive(service);
        yield* publish(service, "thread-1", "running");
        yield* report(service, [{ activityId: "card-a", pushToken: "card-token" }]);
        yield* publish(service, "thread-2", "running");
        expect(events(apple.sent)).toEqual(["start:start-1"]);
        const stored = (yield* readDevices).devices as Array<{ liveActivityCards?: unknown }>;
        expect(stored[0]?.liveActivityCards).toEqual([]);
      }).pipe(Effect.scoped),
    );

    it.effect("leaves phones without Live Activities alone", () =>
      Effect.gen(function* () {
        const apple = fakeApple();
        const { service } = yield* liveService(apple);
        expect(yield* registerIphone(service, IPHONE)).toEqual({ pushAvailable: true });
        yield* publish(service, "thread-1", "running");
        yield* publish(service, "thread-1", "completed");
        expect(livePushes(apple.sent)).toEqual([]);
        expect(yield* report(service, [{ activityId: "card-a", pushToken: "t" }])).toEqual({
          liveActivities: false,
        });
        // Turning Live Activities off forgets the phone's cards.
        yield* registerLive(service);
        yield* report(service, [{ activityId: "card-a", pushToken: "card-token" }]);
        yield* registerIphone(service, IPHONE);
        yield* publish(service, "thread-2", "running");
        expect(events(apple.sent)).toEqual([]);
      }).pipe(Effect.scoped),
    );
  });
});

describe("DirectPush with teammates", () => {
  const joelene = PersonId.make("person:joelene");
  const finish = (service: DirectPush.DirectPush["Service"], thread: string, personId?: PersonId) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make(thread);
      yield* service.publishThreadState({ threadId, state: activity("running", thread), personId });
      yield* service.publishThreadState({
        threadId,
        state: activity("completed", thread),
        personId,
      });
    });
  const alertedTokens = (sent: ReadonlyArray<ApnsRequest>) =>
    sent
      .filter((request) => request.headers["apns-push-type"] === "alert")
      .map((request) => decodeURIComponent(request.path.replace("/3/device/", "")));
  const twoIphones = (apple: ReturnType<typeof fakeApple>) =>
    Effect.gen(function* () {
      const made = yield* makeService(fakeGoogle().client, apple.transport);
      yield* made.installAppleKey;
      yield* registerIphone(made.service, "owner-iphone");
      yield* made.service.registerDevice(
        {
          token: "joelene-iphone",
          platform: "ios",
          appId: "com.putmantechnologies.putmancode",
          apnsEnvironment: "production",
          label: "iPhone",
        },
        joelene,
      );
      return made;
    });

  it.effect("alerts only the phones of the person who started the chat", () =>
    Effect.gen(function* () {
      const google = fakeGoogle();
      const { service, installKey, readDevices } = yield* makeService(google.client);
      yield* installKey;
      yield* register(service, "owner-phone");
      yield* service.registerDevice({ token: "joelene-phone", platform: "android" }, joelene);

      yield* finish(service, "thread-owner");
      expect(google.sent.map((message) => message.token)).toEqual(["owner-phone"]);
      yield* finish(service, "thread-joelene", joelene);
      expect(google.sent.map((message) => message.token)).toEqual(["owner-phone", "joelene-phone"]);
      // Phones the owner registered before people existed stay the owner's.
      expect((yield* readDevices).devices).toMatchObject([
        { token: "joelene-phone", personId: joelene },
        { token: "owner-phone" },
      ]);
      expect((yield* readDevices).devices[1]).not.toHaveProperty("personId");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps each person's newest phones, so a teammate's never push out the owner's", () =>
    Effect.gen(function* () {
      const { service, readDevices } = yield* makeService(fakeGoogle().client);
      yield* register(service, "owner-phone");
      for (let index = 0; index < 21; index++) {
        yield* service.registerDevice({ token: `joelene-${index}`, platform: "android" }, joelene);
      }
      const tokens = (yield* readDevices).devices.map((device) => device.token);
      expect(tokens).toContain("owner-phone");
      expect(tokens).not.toContain("joelene-0");
      expect(tokens.filter((token) => token.startsWith("joelene-"))).toHaveLength(20);
    }).pipe(Effect.scoped),
  );

  it.effect("holds a chat's alert only while its own person is at a computer", () =>
    Effect.gen(function* () {
      const apple = fakeApple();
      const { service } = yield* twoIphones(apple);

      yield* service.reportDeskPresence({ clientId: "joelene-laptop", active: true }, joelene);
      yield* finish(service, "thread-owner");
      yield* finish(service, "thread-joelene", joelene);
      expect(alertedTokens(apple.sent)).toEqual(["owner-iphone"]);

      // The same window id from the owner's session neither holds nor frees Joelene's alerts.
      yield* service.reportDeskPresence({ clientId: "joelene-laptop", active: false });
      expect(alertedTokens(apple.sent)).toEqual(["owner-iphone"]);
      yield* service.reportDeskPresence({ clientId: "joelene-laptop", active: false }, joelene);
      expect(alertedTokens(apple.sent)).toEqual(["owner-iphone", "joelene-iphone"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a teammate from forgetting, testing or reading the owner's phone", () =>
    Effect.gen(function* () {
      const apple = fakeApple();
      const { service, readDevices } = yield* twoIphones(apple);

      yield* service.unregisterDevice({ token: "owner-iphone" }, joelene);
      expect((yield* readDevices).devices.map((device) => device.token)).toContain("owner-iphone");
      expect((yield* service.sendTest({ token: "owner-iphone" }, joelene)).sent).toBe(false);
      expect(
        yield* service.reportLiveActivities(
          { deviceToken: "owner-iphone", activities: [{ activityId: "card-a" }] },
          joelene,
        ),
      ).toEqual({ liveActivities: false });
      expect(apple.sent).toEqual([]);

      yield* service.unregisterDevice({ token: "joelene-iphone" }, joelene);
      expect((yield* readDevices).devices.map((device) => device.token)).toEqual(["owner-iphone"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a teammate from taking the owner's phone, but lets the owner take theirs", () =>
    Effect.gen(function* () {
      const apple = fakeApple();
      const { service, readDevices } = yield* twoIphones(apple);

      const taken = yield* service
        .registerDevice({ token: "owner-iphone", platform: "android" }, joelene)
        .pipe(Effect.flip);
      expect(taken).toMatchObject({ _tag: "PushDeviceError" });
      expect(
        (yield* readDevices).devices.find((device) => device.token === "owner-iphone"),
      ).not.toHaveProperty("personId");

      yield* registerIphone(service, "joelene-iphone");
      expect(
        (yield* readDevices).devices.find((device) => device.token === "joelene-iphone"),
      ).not.toHaveProperty("personId");
    }).pipe(Effect.scoped),
  );

  it.effect("starts each person's Live Activity card for their own chats only", () =>
    Effect.gen(function* () {
      const apple = fakeApple();
      const made = yield* makeService(fakeGoogle().client, apple.transport);
      yield* made.installAppleKey;
      const registerLive = (token: string, startToken: string, personId?: PersonId) =>
        made.service.registerDevice(
          {
            token,
            platform: "ios",
            appId: "com.putmantechnologies.putmancode",
            apnsEnvironment: "production",
            liveActivities: { link: "putmancode:///?liveActivity=env-1", startToken },
          },
          personId,
        );
      yield* registerLive("owner-iphone", "owner-start");
      yield* registerLive("joelene-iphone", "joelene-start", joelene);
      const starts = () =>
        apple.sent
          .filter((request) => request.headers["apns-push-type"] === "liveactivity")
          .map((request) => decodeURIComponent(request.path.replace("/3/device/", "")));

      yield* made.service.publishThreadState({
        threadId: ThreadId.make("thread-joelene"),
        state: activity("running", "thread-joelene"),
        personId: joelene,
      });
      yield* made.syncLiveActivities;
      expect(starts()).toEqual(["joelene-start"]);

      yield* made.service.publishThreadState({
        threadId: ThreadId.make("thread-owner"),
        state: activity("running", "thread-owner"),
      });
      yield* made.syncLiveActivities;
      expect(starts()).toEqual(["joelene-start", "owner-start"]);
    }).pipe(Effect.scoped),
  );
});
