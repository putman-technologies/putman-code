import {
  PushDeviceError,
  type RegisterPushDeviceInput,
  type RegisterPushDeviceResult,
  type SendTestPushInput,
  type SendTestPushResult,
  type ThreadId,
  type UnregisterPushDeviceInput,
  type UnregisterPushDeviceResult,
} from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerConfig from "../config.ts";
import { decodeFcmServiceAccount, makeFcmSender, type FcmSender } from "./FcmSender.ts";
import {
  agentAlertMessage,
  decideThreadAlert,
  nextThreadAlertMemory,
  testAlertMessage,
  type FcmMessage,
  type ThreadAlertMemory,
} from "./pushAlerts.ts";

/**
 * Phone alerts sent straight to Firebase, since PutmanCode has no hosted relay. Phones' FCM tokens
 * and the owner's service-account key live in `<state>/push/`. AgentAwarenessRelay still works out
 * thread states; this service decides which changes alert and delivers them.
 */
export class DirectPush extends Context.Service<
  DirectPush,
  {
    /** True when a Firebase key is installed and at least one phone asked for alerts. */
    readonly isActive: Effect.Effect<boolean>;
    readonly registerDevice: (
      input: RegisterPushDeviceInput,
    ) => Effect.Effect<RegisterPushDeviceResult, PushDeviceError>;
    readonly unregisterDevice: (
      input: UnregisterPushDeviceInput,
    ) => Effect.Effect<UnregisterPushDeviceResult, PushDeviceError>;
    readonly sendTest: (input: SendTestPushInput) => Effect.Effect<SendTestPushResult>;
    /** Called with each newly published thread state; alerts only on real transitions. */
    readonly publishThreadState: (input: {
      readonly threadId: ThreadId;
      readonly state: RelayAgentActivityState | null;
    }) => Effect.Effect<void>;
  }
>()("t3/push/DirectPush") {}

const SERVICE_ACCOUNT_FILE_ENV = "PUTMANCODE_FCM_SERVICE_ACCOUNT_FILE";
const MAX_DEVICES = 20;

const StoredPushDevice = Schema.Struct({
  token: Schema.String,
  platform: Schema.Literals(["android"]),
  label: Schema.optional(Schema.String),
  appVersion: Schema.optional(Schema.String),
  registeredAt: Schema.String,
  lastSeenAt: Schema.String,
});
type StoredPushDevice = typeof StoredPushDevice.Type;

const StoredPushDevices = Schema.Struct({
  version: Schema.Literal(1),
  devices: Schema.Array(StoredPushDevice),
});
const decodeStoredDevices = Schema.decodeUnknownOption(Schema.fromJsonString(StoredPushDevices));

/** Short enough to log without exposing the token. */
function tokenHint(token: string): string {
  return `…${token.slice(-6)}`;
}

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const httpClient = yield* HttpClient.HttpClient;

  const pushDir = path.join(config.stateDir, "push");
  const devicesPath = path.join(pushDir, "devices.json");
  const envKeyPath = yield* Config.String(SERVICE_ACCOUNT_FILE_ENV).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const serviceAccountPath = Option.getOrElse(envKeyPath, () =>
    path.join(pushDir, "fcm-service-account.json"),
  );

  const storeLock = yield* Semaphore.make(1);
  let devices: ReadonlyArray<StoredPushDevice> | undefined;

  const loadDevices = Effect.gen(function* () {
    if (devices !== undefined) return devices;
    const contents = yield* fs.readFileString(devicesPath).pipe(Effect.option);
    const decoded = Option.flatMap(contents, (text) => decodeStoredDevices(text));
    if (Option.isSome(contents) && Option.isNone(decoded)) {
      yield* Effect.logWarning("push device list is unreadable; starting with no phones", {
        devicesPath,
      });
    }
    devices = Option.match(decoded, { onNone: () => [], onSome: (value) => value.devices });
    return devices;
  });

  const saveDevices = (next: ReadonlyArray<StoredPushDevice>) =>
    writeFileStringAtomically({
      filePath: devicesPath,
      contents: `${JSON.stringify({ version: 1, devices: next }, null, 2)}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.tap(() =>
        Effect.sync(() => {
          devices = next;
        }),
      ),
      Effect.mapError(
        (cause) =>
          new PushDeviceError({ message: `Could not save the phone list: ${String(cause)}` }),
      ),
    );

  const removeTokens = (tokens: ReadonlySet<string>) =>
    storeLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* loadDevices;
        const next = current.filter((device) => !tokens.has(device.token));
        if (next.length !== current.length) yield* saveDevices(next);
      }),
    );

  // The key is re-read when its file changes, so installing or rotating it needs no restart.
  let sender: { readonly key: string; readonly sender: FcmSender } | null | undefined;
  const loadSender = Effect.gen(function* () {
    const contents = yield* fs.readFileString(serviceAccountPath).pipe(Effect.option);
    if (Option.isNone(contents)) {
      sender = null;
      return null;
    }
    if (sender && sender.key === contents.value) return sender.sender;
    const account = decodeFcmServiceAccount(contents.value);
    if (Option.isNone(account)) {
      if (sender !== null) {
        yield* Effect.logWarning(
          "Firebase key file is not a service-account key; phone alerts are off",
          { serviceAccountPath },
        );
      }
      sender = null;
      return null;
    }
    const made = yield* makeFcmSender(account.value).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    yield* Effect.logInfo("phone alerts enabled with Firebase project", {
      projectId: made.projectId,
    });
    sender = { key: contents.value, sender: made };
    return made;
  });
  // Checked on every agent event, so the file read is cached briefly.
  const [cachedSender, invalidateSender] = yield* Effect.cachedInvalidateWithTTL(
    loadSender,
    "15 seconds",
  );

  // Network blips, rate limits and Google outages are retried twice; other errors are final.
  const deliver = (fcm: FcmSender, message: FcmMessage) =>
    fcm.send(message).pipe(
      Effect.retry({
        times: 2,
        schedule: Schedule.exponential("1 second"),
        while: (error) => error.status === null || error.status >= 500 || error.status === 429,
      }),
      Effect.map((result): "sent" | "unregistered" =>
        result.unregistered ? "unregistered" : "sent",
      ),
    );

  const memoryByThread = new Map<ThreadId, ThreadAlertMemory>();

  const publishThreadState: DirectPush["Service"]["publishThreadState"] = Effect.fn(
    "DirectPush.publishThreadState",
  )(
    function* ({ threadId, state }) {
      const previous = memoryByThread.get(threadId);
      const memory = nextThreadAlertMemory(state);
      if (memory === undefined) memoryByThread.delete(threadId);
      else memoryByThread.set(threadId, memory);

      const nowMs = yield* Clock.currentTimeMillis;
      const kind = decideThreadAlert({ previous, next: state, nowMs });
      if (kind === null || state === null) return;
      const fcm = yield* cachedSender;
      if (fcm === null) return;
      const targets = yield* loadDevices;
      if (targets.length === 0) return;

      const gone = new Set<string>();
      yield* Effect.forEach(
        targets,
        (device) =>
          deliver(fcm, agentAlertMessage(device.token, state)).pipe(
            Effect.tap((outcome) =>
              outcome === "unregistered" ? Effect.sync(() => gone.add(device.token)) : Effect.void,
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning("phone alert delivery failed", {
                threadId,
                device: tokenHint(device.token),
                cause: Cause.pretty(cause),
              }),
            ),
          ),
        { concurrency: 4, discard: true },
      );
      yield* Effect.logInfo("phone alert sent", {
        threadId,
        kind,
        phase: state.phase,
        devices: targets.length - gone.size,
      });
      if (gone.size > 0) {
        yield* Effect.logInfo("forgetting phones Firebase no longer knows", { count: gone.size });
        yield* removeTokens(gone).pipe(Effect.ignore({ log: true }));
      }
    },
    (effect, { threadId }) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("phone alert publish failed", { threadId, cause: Cause.pretty(cause) }),
        ),
      ),
  );

  const registerDevice: DirectPush["Service"]["registerDevice"] = (input) =>
    storeLock.withPermits(1)(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const current = yield* loadDevices;
        const existing = current.find((device) => device.token === input.token);
        const updated: StoredPushDevice = {
          token: input.token,
          platform: input.platform,
          ...(input.label === undefined ? {} : { label: input.label }),
          ...(input.appVersion === undefined ? {} : { appVersion: input.appVersion }),
          registeredAt: existing?.registeredAt ?? now,
          lastSeenAt: now,
        };
        // Newest first; the oldest phones fall off once the list is full.
        const next = [updated, ...current.filter((device) => device.token !== input.token)].slice(
          0,
          MAX_DEVICES,
        );
        yield* saveDevices(next);
        if (existing === undefined) {
          yield* Effect.logInfo("phone registered for alerts", {
            device: tokenHint(input.token),
            label: input.label ?? null,
          });
        }
        yield* invalidateSender;
        const fcm = yield* cachedSender;
        return { pushAvailable: fcm !== null };
      }),
    );

  const unregisterDevice: DirectPush["Service"]["unregisterDevice"] = (input) =>
    removeTokens(new Set([input.token])).pipe(Effect.as({}));

  const sendTest: DirectPush["Service"]["sendTest"] = Effect.fn("DirectPush.sendTest")(
    function* (input) {
      yield* invalidateSender;
      const fcm = yield* cachedSender;
      if (fcm === null) {
        return {
          sent: false,
          reason: "This server has no Firebase key yet, so it can't send notifications.",
        };
      }
      const outcome = yield* deliver(fcm, testAlertMessage(input.token)).pipe(
        Effect.map((value) => ({ ok: true as const, value })),
        Effect.catchCause((cause) => {
          const error = Cause.squash(cause);
          return Effect.succeed({
            ok: false as const,
            value: error instanceof Error ? error.message : String(error),
          });
        }),
      );
      if (!outcome.ok) return { sent: false, reason: outcome.value };
      if (outcome.value === "unregistered") {
        yield* removeTokens(new Set([input.token])).pipe(Effect.ignore({ log: true }));
        return {
          sent: false,
          reason: "Firebase doesn't recognize this phone. Reopen the app to register again.",
        };
      }
      return { sent: true };
    },
  );

  const isActive = Effect.gen(function* () {
    const fcm = yield* cachedSender;
    if (fcm === null) return false;
    return (yield* loadDevices).length > 0;
  }).pipe(Effect.orElseSucceed(() => false));

  return DirectPush.of({
    isActive,
    registerDevice,
    unregisterDevice,
    sendTest,
    publishThreadState,
  });
});

export const layer = Layer.effect(DirectPush, make);

/** Never sends; for tests and harnesses that build the server without phone alerts. */
export const layerDisabled = Layer.succeed(
  DirectPush,
  DirectPush.of({
    isActive: Effect.succeed(false),
    registerDevice: Effect.fn("DirectPush.registerDevice")(() =>
      Effect.succeed({ pushAvailable: false }),
    ),
    unregisterDevice: Effect.fn("DirectPush.unregisterDevice")(() => Effect.succeed({})),
    sendTest: Effect.fn("DirectPush.sendTest")(() =>
      Effect.succeed({ sent: false, reason: "Phone alerts are off on this server." }),
    ),
    publishThreadState: Effect.fn("DirectPush.publishThreadState")(() => Effect.void),
  }),
);
