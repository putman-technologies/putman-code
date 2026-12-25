import {
  type ApnsEnvironment,
  type PushDevicePlatform,
  PushDeviceError,
  type RegisterPushDeviceInput,
  type RegisterPushDeviceResult,
  type ReportDeskPresenceInput,
  type ReportDeskPresenceResult,
  type ReportLiveActivitiesInput,
  type ReportLiveActivitiesResult,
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
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerConfig from "../config.ts";
import {
  type ApnsSendError,
  ApnsTransport,
  apnsKeyIdFromFileName,
  decodeApnsKey,
  layerNodeTransport,
  makeApnsSender,
  type ApnsSender,
} from "./ApnsSender.ts";
import {
  decodeFcmServiceAccount,
  makeFcmSender,
  type FcmSender,
  type FcmSendError,
} from "./FcmSender.ts";
import {
  agentAlert,
  apnsNotification,
  decideThreadAlert,
  fcmMessage,
  heldAlertSeen,
  heldAlertStillDue,
  heldAlertsSummary,
  MAX_SEPARATE_HELD_ALERTS,
  nextThreadAlertMemory,
  testAlert,
  type HeldThreadAlert,
  type PhoneAlert,
  type ThreadAlertMemory,
} from "./pushAlerts.ts";

/**
 * Phone alerts sent straight to Firebase (Android) and Apple (iPhone), since PutmanCode has no
 * hosted relay. Phones' device tokens, the owner's Firebase service-account key and Apple push key
 * live in `<state>/push/`. AgentAwarenessRelay still works out thread states; this service decides
 * which changes alert and delivers them.
 */
export class DirectPush extends Context.Service<
  DirectPush,
  {
    /** True when at least one phone asked for alerts and its platform's key is installed. */
    readonly isActive: Effect.Effect<boolean>;
    readonly registerDevice: (
      input: RegisterPushDeviceInput,
    ) => Effect.Effect<RegisterPushDeviceResult, PushDeviceError>;
    readonly unregisterDevice: (
      input: UnregisterPushDeviceInput,
    ) => Effect.Effect<UnregisterPushDeviceResult, PushDeviceError>;
    readonly sendTest: (input: SendTestPushInput) => Effect.Effect<SendTestPushResult>;
    /**
     * PutmanCode: a computer's PutmanCode window reports whether its owner is using it. Phone
     * alerts wait while one is, since the owner sees the chat there, and go out once none is,
     * unless their chat was answered, settled or opened meanwhile.
     */
    readonly reportDeskPresence: (
      input: ReportDeskPresenceInput,
    ) => Effect.Effect<ReportDeskPresenceResult>;
    /** PutmanCode: an iPhone lists the Live Activity cards it shows for this server. */
    readonly reportLiveActivities: (
      input: ReportLiveActivitiesInput,
    ) => Effect.Effect<ReportLiveActivitiesResult, PushDeviceError>;
    /**
     * PutmanCode: a chat's read watermark moved (`thread.visit-recorded`). A held alert for news
     * at or before it was seen on the computer and is dropped.
     */
    readonly noteThreadVisit: (input: {
      readonly threadId: ThreadId;
      readonly lastVisitedAt: string;
    }) => Effect.Effect<void>;
    /** Called with each newly published thread state; alerts only on real transitions. */
    readonly publishThreadState: (input: {
      readonly threadId: ThreadId;
      readonly state: RelayAgentActivityState | null;
    }) => Effect.Effect<void>;
  }
>()("t3/push/DirectPush") {}

const SERVICE_ACCOUNT_FILE_ENV = "PUTMANCODE_FCM_SERVICE_ACCOUNT_FILE";
/** A downloaded Apple push key; by default the first `AuthKey_<key id>.p8` in `<state>/push/`. */
const APNS_KEY_FILE_ENV = "PUTMANCODE_APNS_KEY_FILE";
/** Needed only when the key file is not named `AuthKey_<key id>.p8`. */
const APNS_KEY_ID_ENV = "PUTMANCODE_APNS_KEY_ID";
const APNS_TEAM_ID_ENV = "PUTMANCODE_APNS_TEAM_ID";
/** Putman Technologies, LLC, the team the PutmanCode iPhone app ships under. */
const PUTMANCODE_APPLE_TEAM_ID = "2NZKUVA6F5";
/** The PutmanCode iPhone app, for phones that registered without saying their bundle id. */
const PUTMANCODE_IOS_APP_ID = "com.putmantechnologies.putmancode";
const MAX_DEVICES = 20;
/**
 * How long a window's "in use" report counts. Windows in use report every 30 seconds, so a
 * computer that sleeps, loses its connection or quits stops holding alerts back within this.
 */
const DESK_PRESENCE_TTL_MS = 90_000;
const MAX_DESK_CLIENTS = 50;

const StoredPushDevice = Schema.Struct({
  token: Schema.String,
  platform: Schema.Literals(["android", "ios"]),
  appId: Schema.optional(Schema.String),
  apnsEnvironment: Schema.optional(Schema.Literals(["production", "development"])),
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

/** Where one alert goes. */
interface PushTarget {
  readonly token: string;
  readonly platform: PushDevicePlatform;
  readonly appId?: string | undefined;
  readonly apnsEnvironment?: ApnsEnvironment | undefined;
}

interface Senders {
  readonly fcm: FcmSender | null;
  readonly apns: ApnsSender | null;
}

function canReach(senders: Senders, platform: PushDevicePlatform): boolean {
  return platform === "ios" ? senders.apns !== null : senders.fcm !== null;
}

function noKeyReason(platform: PushDevicePlatform): string {
  return platform === "ios"
    ? "This server has no Apple push key yet, so it can't send notifications to iPhones."
    : "This server has no Firebase key yet, so it can't send notifications.";
}

const optionalEnv = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const httpClient = yield* HttpClient.HttpClient;
  const apnsTransport = yield* ApnsTransport;
  const scope = yield* Effect.scope;

  const pushDir = path.join(config.stateDir, "push");
  const devicesPath = path.join(pushDir, "devices.json");
  const envKeyPath = yield* optionalEnv(SERVICE_ACCOUNT_FILE_ENV);
  const envApnsKeyPath = yield* optionalEnv(APNS_KEY_FILE_ENV);
  const envApnsKeyId = yield* optionalEnv(APNS_KEY_ID_ENV);
  const apnsTeamId = Option.getOrElse(
    yield* optionalEnv(APNS_TEAM_ID_ENV),
    () => PUTMANCODE_APPLE_TEAM_ID,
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

  // Keys are re-read when their files change, so installing or rotating one needs no restart.
  let sender: { readonly key: string; readonly sender: FcmSender } | null | undefined;
  const loadFcmSender = Effect.gen(function* () {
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

  const findApnsKeyFile = Effect.gen(function* () {
    if (Option.isSome(envApnsKeyPath)) return envApnsKeyPath;
    const names = yield* fs.readDirectory(pushDir).pipe(Effect.orElseSucceed(() => []));
    const name = names.toSorted().find((entry) => Option.isSome(apnsKeyIdFromFileName(entry)));
    return name === undefined ? Option.none<string>() : Option.some(path.join(pushDir, name));
  });

  let apnsSender: { readonly key: string; readonly sender: ApnsSender } | null | undefined;
  const loadApnsSender = Effect.gen(function* () {
    const keyPath = yield* findApnsKeyFile;
    const contents = yield* Option.match(keyPath, {
      onNone: () => Effect.succeedNone,
      onSome: (file) => fs.readFileString(file).pipe(Effect.option),
    });
    if (Option.isNone(keyPath) || Option.isNone(contents)) {
      apnsSender = null;
      return null;
    }
    const keyId = Option.orElse(envApnsKeyId, () =>
      apnsKeyIdFromFileName(path.basename(keyPath.value)),
    );
    const cacheKey = `${Option.getOrElse(keyId, () => "")}:${apnsTeamId}:${contents.value}`;
    if (apnsSender && apnsSender.key === cacheKey) return apnsSender.sender;
    const key = Option.flatMap(keyId, (id) =>
      decodeApnsKey({ keyId: id, teamId: apnsTeamId, privateKey: contents.value }),
    );
    if (Option.isNone(key)) {
      if (apnsSender !== null) {
        yield* Effect.logWarning(
          Option.isNone(keyId)
            ? `Apple push key file is not named AuthKey_<key id>.p8 and ${APNS_KEY_ID_ENV} is unset; iPhone alerts are off`
            : "Apple push key file is not a .p8 private key; iPhone alerts are off",
          { keyPath: keyPath.value },
        );
      }
      apnsSender = null;
      return null;
    }
    const made = yield* makeApnsSender(key.value).pipe(
      Effect.provideService(ApnsTransport, apnsTransport),
    );
    yield* Effect.logInfo("iPhone alerts enabled with Apple push key", {
      keyId: made.keyId,
      teamId: apnsTeamId,
    });
    apnsSender = { key: cacheKey, sender: made };
    return made;
  });

  // Checked on every agent event, so the file reads are cached briefly.
  const [cachedSenders, invalidateSenders] = yield* Effect.cachedInvalidateWithTTL(
    Effect.all({ fcm: loadFcmSender, apns: loadApnsSender }),
    "15 seconds",
  );

  const sendOnce = (
    senders: Senders,
    target: PushTarget,
    alert: PhoneAlert,
  ): Effect.Effect<{ readonly unregistered: boolean } | null, FcmSendError | ApnsSendError> => {
    if (target.platform === "ios") {
      return senders.apns === null
        ? Effect.succeed(null)
        : senders.apns.send(
            {
              token: target.token,
              topic: target.appId ?? PUTMANCODE_IOS_APP_ID,
              environment: target.apnsEnvironment ?? "production",
            },
            apnsNotification(alert),
          );
    }
    return senders.fcm === null
      ? Effect.succeed(null)
      : senders.fcm.send(fcmMessage(target.token, alert));
  };

  // Network blips, rate limits and push-service outages are retried twice; other errors are final.
  const deliver = (senders: Senders, target: PushTarget, alert: PhoneAlert) =>
    sendOnce(senders, target, alert).pipe(
      Effect.retry({
        times: 2,
        schedule: Schedule.exponential("1 second"),
        while: (error) => error.status === null || error.status >= 500 || error.status === 429,
      }),
      Effect.map((result): "sent" | "unregistered" | "no-key" =>
        result === null ? "no-key" : result.unregistered ? "unregistered" : "sent",
      ),
    );

  const memoryByThread = new Map<ThreadId, ThreadAlertMemory>();

  /** Delivers one alert to every phone that can get it, and forgets phones their service dropped. */
  const sendToPhones = Effect.fnUntraced(function* (
    alert: PhoneAlert,
    details: Readonly<Record<string, unknown>>,
  ) {
    const senders = yield* cachedSenders;
    const targets = (yield* loadDevices).filter((device) => canReach(senders, device.platform));
    if (targets.length === 0) return;
    const gone = new Set<string>();
    yield* Effect.forEach(
      targets,
      (device) =>
        deliver(senders, device, alert).pipe(
          Effect.tap((outcome) =>
            outcome === "unregistered" ? Effect.sync(() => gone.add(device.token)) : Effect.void,
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("phone alert delivery failed", {
              ...details,
              device: tokenHint(device.token),
              platform: device.platform,
              cause: Cause.pretty(cause),
            }),
          ),
        ),
      { concurrency: 4, discard: true },
    );
    yield* Effect.logInfo("phone alert sent", { ...details, devices: targets.length - gone.size });
    if (gone.size > 0) {
      yield* Effect.logInfo("forgetting phones their push service no longer knows", {
        count: gone.size,
      });
      yield* removeTokens(gone).pipe(Effect.ignore({ log: true }));
    }
  });

  // PutmanCode: the latest report from each PutmanCode window on a computer.
  const deskReports = new Map<string, { readonly active: boolean; readonly atMs: number }>();
  /** When the newest "in use" report runs out, or null when no computer is in use now. */
  const deskInUseUntil = (nowMs: number): number | null => {
    let newestMs: number | null = null;
    for (const [clientId, report] of deskReports) {
      if (nowMs - report.atMs > DESK_PRESENCE_TTL_MS) deskReports.delete(clientId);
      else if (report.active) newestMs = Math.max(newestMs ?? report.atMs, report.atMs);
    }
    return newestMs === null ? null : newestMs + DESK_PRESENCE_TTL_MS;
  };
  const ownerAtDesk = (nowMs: number) => deskInUseUntil(nowMs) !== null;

  // PutmanCode: alerts held back while the owner is at a computer, the latest per chat. They are
  // delayed, not dropped: once no computer reports being in use they go out, unless their chat was
  // answered, settled or opened meanwhile.
  const heldByThread = new Map<ThreadId, HeldThreadAlert>();
  // Each chat's read watermark (`lastVisitedAt`), kept for chats with live state or a held alert.
  const visitedAtByThread = new Map<ThreadId, number>();
  let flushTimer: Fiber.Fiber<void> | undefined;

  const flushHeldAlerts: Effect.Effect<void> = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    // A window reported in use after this flush was planned.
    if (ownerAtDesk(nowMs)) return yield* scheduleHeldFlush(nowMs);
    const candidates = [...heldByThread];
    heldByThread.clear();
    const due: Array<HeldThreadAlert> = [];
    for (const [threadId, held] of candidates) {
      // Re-checked now against the latest state published for the chat and its read watermark.
      const reason = !heldAlertStillDue(held, memoryByThread.get(threadId))
        ? "resolved"
        : heldAlertSeen(held, visitedAtByThread.get(threadId))
          ? "opened"
          : null;
      if (reason === null) due.push(held);
      else yield* Effect.logInfo("held phone alert dropped", { threadId, reason });
    }
    if (due.length === 0) return;
    if (due.length <= MAX_SEPARATE_HELD_ALERTS) {
      yield* Effect.forEach(
        due,
        (held) =>
          sendToPhones(agentAlert(held.state), {
            threadId: held.state.threadId,
            kind: held.kind,
            phase: held.state.phase,
            held: true,
          }),
        { discard: true },
      );
      return;
    }
    yield* sendToPhones(heldAlertsSummary(due.map((held) => held.state)), {
      kind: "summary",
      chats: due.length,
      held: true,
    });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("held phone alerts could not be sent", { cause: Cause.pretty(cause) }),
    ),
  );

  /** Sends held alerts once the last "in use" report runs out; re-planned on every report. */
  const scheduleHeldFlush = Effect.fn("DirectPush.scheduleHeldFlush")(function* (nowMs: number) {
    const previous = flushTimer;
    flushTimer = undefined;
    if (previous !== undefined) yield* Fiber.interrupt(previous);
    if (heldByThread.size === 0) return;
    const untilMs = deskInUseUntil(nowMs);
    // Forked into the service's scope, so a window that closes mid-flush can't cut it short;
    // the report that ended the hold still waits for it.
    if (untilMs === null) {
      yield* Fiber.join(yield* flushHeldAlerts.pipe(Effect.forkIn(scope)));
      return;
    }
    flushTimer = yield* Effect.sleep(untilMs - nowMs + 1).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          flushTimer = undefined;
          return flushHeldAlerts;
        }),
      ),
      Effect.forkIn(scope),
    );
  });

  const reportDeskPresence: DirectPush["Service"]["reportDeskPresence"] = Effect.fn(
    "DirectPush.reportDeskPresence",
  )(function* (input) {
    const nowMs = yield* Clock.currentTimeMillis;
    const wasAtDesk = ownerAtDesk(nowMs);
    deskReports.delete(input.clientId);
    deskReports.set(input.clientId, { active: input.active, atMs: nowMs });
    // Windows that stopped reporting age out above; this caps a flood of fresh ids.
    while (deskReports.size > MAX_DESK_CLIENTS) {
      const oldest = deskReports.keys().next().value;
      if (oldest === undefined) break;
      deskReports.delete(oldest);
    }
    const atDesk = ownerAtDesk(nowMs);
    if (atDesk !== wasAtDesk) {
      yield* Effect.logInfo(
        atDesk
          ? "PutmanCode is in use on a computer; holding phone alerts"
          : "PutmanCode is no longer in use on a computer; phone alerts resume",
        { heldAlerts: heldByThread.size },
      );
    }
    // Leaving sends what was held at once; another "in use" report pushes the send back.
    if (heldByThread.size > 0) yield* scheduleHeldFlush(nowMs);
    return {};
  });

  const noteThreadVisit: DirectPush["Service"]["noteThreadVisit"] = Effect.fn(
    "DirectPush.noteThreadVisit",
  )(function* ({ threadId, lastVisitedAt }) {
    const visitedAtMs = Date.parse(lastVisitedAt);
    if (!Number.isFinite(visitedAtMs)) return;
    if (!memoryByThread.has(threadId) && !heldByThread.has(threadId)) return;
    visitedAtByThread.set(threadId, Math.max(visitedAtByThread.get(threadId) ?? 0, visitedAtMs));
    const held = heldByThread.get(threadId);
    if (held !== undefined && heldAlertSeen(held, visitedAtByThread.get(threadId))) {
      heldByThread.delete(threadId);
      yield* Effect.logInfo("held phone alert dropped", { threadId, reason: "opened" });
    }
  });

  const publishThreadState: DirectPush["Service"]["publishThreadState"] = Effect.fn(
    "DirectPush.publishThreadState",
  )(
    function* ({ threadId, state }) {
      const previous = memoryByThread.get(threadId);
      const memory = nextThreadAlertMemory(state);
      if (memory === undefined) {
        memoryByThread.delete(threadId);
        visitedAtByThread.delete(threadId);
      } else memoryByThread.set(threadId, memory);

      const nowMs = yield* Clock.currentTimeMillis;
      const kind = decideThreadAlert({ previous, next: state, nowMs });
      const held = heldByThread.get(threadId);
      if (kind === null || state === null) {
        // The wait was answered, a new run began, or the chat was settled, archived or deleted.
        if (held !== undefined && !heldAlertStillDue(held, memory)) {
          heldByThread.delete(threadId);
          yield* Effect.logInfo("held phone alert dropped", { threadId, reason: "resolved" });
        }
        return;
      }
      // The owner is looking at PutmanCode on a computer, so the phone waits. A newer alert for
      // the chat replaces the one held before it.
      if (ownerAtDesk(nowMs)) {
        heldByThread.set(threadId, { kind, state });
        yield* Effect.logInfo("phone alert held back: PutmanCode is in use on a computer", {
          threadId,
          kind,
        });
        yield* scheduleHeldFlush(nowMs);
        return;
      }
      // Newer news replaces an alert still waiting for its flush.
      heldByThread.delete(threadId);
      yield* sendToPhones(agentAlert(state), { threadId, kind, phase: state.phase });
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
          ...(input.platform === "ios" && input.appId !== undefined ? { appId: input.appId } : {}),
          ...(input.platform === "ios" && input.apnsEnvironment !== undefined
            ? { apnsEnvironment: input.apnsEnvironment }
            : {}),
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
            platform: input.platform,
            label: input.label ?? null,
          });
        }
        yield* invalidateSenders;
        const senders = yield* cachedSenders;
        return { pushAvailable: canReach(senders, input.platform) };
      }),
    );

  const unregisterDevice: DirectPush["Service"]["unregisterDevice"] = (input) =>
    removeTokens(new Set([input.token])).pipe(Effect.as({}));

  const sendTest: DirectPush["Service"]["sendTest"] = Effect.fn("DirectPush.sendTest")(
    function* (input) {
      const stored = (yield* loadDevices).find((device) => device.token === input.token);
      const platform = input.platform ?? stored?.platform ?? "android";
      const target: PushTarget = {
        token: input.token,
        platform,
        appId: input.appId ?? stored?.appId,
        apnsEnvironment: input.apnsEnvironment ?? stored?.apnsEnvironment,
      };
      yield* invalidateSenders;
      const senders = yield* cachedSenders;
      if (!canReach(senders, platform)) return { sent: false, reason: noKeyReason(platform) };
      const outcome = yield* deliver(senders, target, testAlert).pipe(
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
      if (outcome.value === "no-key") return { sent: false, reason: noKeyReason(platform) };
      if (outcome.value === "unregistered") {
        yield* removeTokens(new Set([input.token])).pipe(Effect.ignore({ log: true }));
        return {
          sent: false,
          reason: `${platform === "ios" ? "Apple" : "Firebase"} doesn't recognize this phone. Reopen the app to register again.`,
        };
      }
      return { sent: true };
    },
  );

  const isActive = Effect.gen(function* () {
    const senders = yield* cachedSenders;
    if (senders.fcm === null && senders.apns === null) return false;
    return (yield* loadDevices).some((device) => canReach(senders, device.platform));
  }).pipe(Effect.orElseSucceed(() => false));

  const reportLiveActivities: DirectPush["Service"]["reportLiveActivities"] = () =>
    Effect.succeed({ liveActivities: false });

  return DirectPush.of({
    isActive,
    registerDevice,
    unregisterDevice,
    sendTest,
    reportDeskPresence,
    reportLiveActivities,
    noteThreadVisit,
    publishThreadState,
  });
});

export const layer = Layer.effect(DirectPush, make).pipe(Layer.provide(layerNodeTransport));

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
    reportDeskPresence: Effect.fn("DirectPush.reportDeskPresence")(() => Effect.succeed({})),
    reportLiveActivities: Effect.fn("DirectPush.reportLiveActivities")(() =>
      Effect.succeed({ liveActivities: false }),
    ),
    noteThreadVisit: Effect.fn("DirectPush.noteThreadVisit")(() => Effect.void),
    publishThreadState: Effect.fn("DirectPush.publishThreadState")(() => Effect.void),
  }),
);
