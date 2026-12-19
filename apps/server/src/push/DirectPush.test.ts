// oxlint-disable effecttsgo/node-builtin-import -- the fake service account needs a real RSA key
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as DirectPush from "./DirectPush.ts";

const { privateKey } = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const serviceAccountJson = JSON.stringify({
  type: "service_account",
  project_id: "putmancode-test",
  client_email: "firebase-adminsdk@putmancode-test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});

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

function activity(phase: RelayAgentActivityState["phase"]): RelayAgentActivityState {
  return {
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-1"),
    projectTitle: "PutmanCode",
    threadTitle: "Fix Android notifications",
    phase,
    headline: phase === "completed" ? "Agent finished" : "Agent is working",
    modelTitle: "Claude",
    // it.effect runs on TestClock, which starts at the epoch, so this time is fresh.
    updatedAt: "1970-01-01T00:00:00.000Z",
    deepLink: "/threads/env-1/thread-1",
  };
}

const makeService = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const service = yield* DirectPush.make;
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
    const readDevices = fs
      .readFileString(path.join(pushDir, "devices.json"))
      .pipe(Effect.map((text) => JSON.parse(text) as { devices: Array<{ token: string }> }));
    return { service, installKey, readDevices };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, client),
        ServerConfig.layerTest(process.cwd(), { prefix: "direct-push-test-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

const register = (service: DirectPush.DirectPush["Service"], token: string) =>
  service.registerDevice({ token, platform: "android", label: "Pixel" });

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
        body: "Agent finished · PutmanCode",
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
});
