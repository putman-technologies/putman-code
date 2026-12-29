import {
  type ApnsEnvironment,
  PersonId,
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
import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
} from "@t3tools/contracts/relay";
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
  isExpiredLiveThreadState,
  liveActivityAttentionKey,
  liveActivityContentKey,
  liveActivityEndPush,
  liveActivityGoesStale,
  liveActivityStartPush,
  liveActivityUpdatePush,
  makeLiveActivityAggregate,
  withLiveActivityTitle,
  type LiveActivityPush,
  type LiveThreadState,
} from "./liveActivities.ts";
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
      personId?: PersonId | undefined,
    ) => Effect.Effect<RegisterPushDeviceResult, PushDeviceError>;
    /** Forgets the phone only if it is the caller's. */
    readonly unregisterDevice: (
      input: UnregisterPushDeviceInput,
      personId?: PersonId | undefined,
    ) => Effect.Effect<UnregisterPushDeviceResult, PushDeviceError>;
    readonly sendTest: (
      input: SendTestPushInput,
      personId?: PersonId | undefined,
    ) => Effect.Effect<SendTestPushResult>;
    /**
     * PutmanCode: a computer's PutmanCode window reports whether its person is using it. Their
     * phone alerts wait while one is, since they see the chat there, and go out once none is,
     * unless their chat was answered, settled or opened meanwhile.
     */
    readonly reportDeskPresence: (
      input: ReportDeskPresenceInput,
      personId?: PersonId | undefined,
    ) => Effect.Effect<ReportDeskPresenceResult>;
    /** PutmanCode: an iPhone lists the Live Activity cards it shows for this server. */
    readonly reportLiveActivities: (
      input: ReportLiveActivitiesInput,
      personId?: PersonId | undefined,
    ) => Effect.Effect<ReportLiveActivitiesResult, PushDeviceError>;
    /**
     * PutmanCode: a chat's read watermark moved (`thread.visit-recorded`). A held alert for news
     * at or before it was seen on the computer and is dropped.
     */
    readonly noteThreadVisit: (input: {
      readonly threadId: ThreadId;
      readonly lastVisitedAt: string;
    }) => Effect.Effect<void>;
    /**
     * Called with each newly published thread state; alerts only on real transitions, and only the
     * phones of the thread's creator (`personId`, absent for the owner, read with a state).
     */
    readonly publishThreadState: (input: {
      readonly threadId: ThreadId;
      readonly state: RelayAgentActivityState | null;
      readonly personId?: PersonId | undefined;
    }) => Effect.Effect<void>;
    /**
     * Sends one alert to `personId`'s phones now (absent: the owner's), even while they use a
     * computer: help requests and notes are rare and meant to reach them.
     */
    readonly sendAlert: (input: {
      readonly alert: PhoneAlert;
      readonly personId?: PersonId | undefined;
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
/** Newest first: each person keeps their newest phones, so nobody's phones push out another's. */
const keepNewestPerPerson = (devices: ReadonlyArray<StoredPushDevice>) => {
  const counts = new Map<string | undefined, number>();
  return devices.filter((device) => {
    const count = counts.get(device.personId) ?? 0;
    counts.set(device.personId, count + 1);
    return count < MAX_DEVICES;
  });
};
/**
 * How long a window's "in use" report counts. Windows in use report every 30 seconds, so a
 * computer that sleeps, loses its connection or quits stops holding alerts back within this.
 */
const DESK_PRESENCE_TTL_MS = 90_000;
const MAX_DESK_CLIENTS = 50;
/** PutmanCode: how often Live Activity cards are re-checked without news, for timers below. */
const LIVE_ACTIVITY_TICK = "1 minute";
/** A card whose content hasn't changed is re-sent this often, to push back its stale date. */
const LIVE_ACTIVITY_REFRESH_MS = 4 * 60 * 1000;
/** After the last agent finishes, the card shows the result this long before it ends. */
const LIVE_ACTIVITY_LINGER_MS = 5 * 60 * 1000;
/** How long a phone has to report a card this server started before the server stops waiting. */
const LIVE_ACTIVITY_START_REPORT_MS = 3 * 60 * 1000;
/** A card the phone just started may arrive before the work it is for; it is not ended this soon. */
const LIVE_ACTIVITY_END_GRACE_MS = 60 * 1000;
/** With frequent updates off in iOS Settings, routine changes wait this long between pushes. */
const LIVE_ACTIVITY_THROTTLED_INTERVAL_MS = 10 * 1000;

const StoredPushDevice = Schema.Struct({
  token: Schema.String,
  platform: Schema.Literals(["android", "ios"]),
  /** The person whose session registered the phone; absent for the owner. */
  personId: Schema.optional(PersonId),
  appId: Schema.optional(Schema.String),
  apnsEnvironment: Schema.optional(Schema.Literals(["production", "development"])),
  label: Schema.optional(Schema.String),
  appVersion: Schema.optional(Schema.String),
  registeredAt: Schema.String,
  lastSeenAt: Schema.String,
  // PutmanCode: iPhone Live Activities (see liveActivities.ts).
  liveActivities: Schema.optional(
    Schema.Struct({
      startToken: Schema.optional(Schema.String),
      link: Schema.String,
      title: Schema.optional(Schema.String),
      frequentUpdates: Schema.optional(Schema.Boolean),
    }),
  ),
  /** The cards the phone last reported for this server. */
  liveActivityCards: Schema.optional(
    Schema.Array(
      Schema.Struct({
        activityId: Schema.String,
        pushToken: Schema.optional(Schema.String),
        reportedAt: Schema.String,
      }),
    ),
  ),
});
type StoredPushDevice = typeof StoredPushDevice.Type;
type StoredLiveActivityCard = NonNullable<StoredPushDevice["liveActivityCards"]>[number];

/** PutmanCode: what this server knows about one phone's Live Activity during the current work. */
interface LiveActivitySession {
  /** Agents were working at the last check. */
  working: boolean;
  /** The person removed this server's card during the current work, so none is started again. */
  dismissed: boolean;
  /** When a push-to-start went out that the phone hasn't reported yet. */
  startedAtMs: number | undefined;
  /** A push-to-start the phone never reported; no new start until the current work ends. */
  startFailed: boolean;
  /** What each card (by update token) was last sent. */
  readonly sent: Map<
    string,
    { readonly props: string; readonly attentionKey: string; readonly atMs: number }
  >;
}

type LiveSendOutcome = "sent" | "unregistered" | "failed";

/** One card as the phone reported it; a new update token makes it a different card to forget. */
interface LiveCardRef {
  readonly activityId: string;
  readonly pushToken: string | undefined;
}

/** A push-to-start went out and the phone still hasn't reported the card after the wait. */
function startReportOverdue(session: LiveActivitySession, nowMs: number): boolean {
  return (
    session.startedAtMs !== undefined &&
    nowMs - session.startedAtMs >= LIVE_ACTIVITY_START_REPORT_MS
  );
}

const StoredPushDevices = Schema.Struct({
  version: Schema.Literal(1),
  devices: Schema.Array(StoredPushDevice),
});
const decodeStoredDevices = Schema.decodeUnknownOption(Schema.fromJsonString(StoredPushDevices));

/** Short enough to log without exposing the token. */
function tokenHint(token: string): string {
  return `…${token.slice(-6)}`;
}

/** The phone's entry with Live Activities dropped. */
function withoutLiveActivities(device: StoredPushDevice): StoredPushDevice {
  const { liveActivities: _registration, liveActivityCards: _cards, ...rest } = device;
  return rest;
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

/** The service, plus a way for tests to wait until background Live Activity work has caught up. */
export const makeWithLiveActivitySync = Effect.gen(function* () {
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

  /**
   * Delivers one alert to every phone of `personId` that can get it, and forgets phones their
   * service dropped.
   */
  const sendToPhones = Effect.fnUntraced(function* (
    personId: PersonId | undefined,
    alert: PhoneAlert,
    details: Readonly<Record<string, unknown>>,
  ) {
    const senders = yield* cachedSenders;
    const targets = (yield* loadDevices).filter(
      (device) => device.personId === personId && canReach(senders, device.platform),
    );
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

  // PutmanCode: the latest report from each PutmanCode window on a computer, with its person.
  const deskReports = new Map<
    string,
    { readonly active: boolean; readonly atMs: number; readonly personId: PersonId | undefined }
  >();
  /** When `personId`'s newest "in use" report runs out, or null when they use no computer now. */
  const deskInUseUntil = (personId: PersonId | undefined, nowMs: number): number | null => {
    let newestMs: number | null = null;
    for (const [clientId, report] of deskReports) {
      if (nowMs - report.atMs > DESK_PRESENCE_TTL_MS) deskReports.delete(clientId);
      else if (report.active && report.personId === personId) {
        newestMs = Math.max(newestMs ?? report.atMs, report.atMs);
      }
    }
    return newestMs === null ? null : newestMs + DESK_PRESENCE_TTL_MS;
  };
  const atDesk = (personId: PersonId | undefined, nowMs: number) =>
    deskInUseUntil(personId, nowMs) !== null;

  // Who started each chat with live state or a held alert; absent for the owner's chats.
  const personByThread = new Map<ThreadId, PersonId>();

  // PutmanCode: alerts held back while their person is at a computer, the latest per chat. They
  // are delayed, not dropped: once that person's computers stop reporting being in use they go
  // out, unless their chat was answered, settled or opened meanwhile.
  const heldByThread = new Map<ThreadId, HeldThreadAlert>();
  /** When the next held alert may go out: now, or when its person's desk report runs out. */
  const heldFlushAtMs = (nowMs: number): number | null => {
    let earliestMs: number | null = null;
    for (const personId of new Set([...heldByThread.keys()].map((id) => personByThread.get(id)))) {
      const untilMs = deskInUseUntil(personId, nowMs);
      if (untilMs === null) return nowMs;
      earliestMs = Math.min(earliestMs ?? untilMs, untilMs);
    }
    return earliestMs;
  };
  // Each chat's read watermark (`lastVisitedAt`), kept for chats with live state or a held alert.
  const visitedAtByThread = new Map<ThreadId, number>();
  let flushTimer: Fiber.Fiber<void> | undefined;

  const flushHeldAlerts: Effect.Effect<void> = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    // A person whose window reported in use after this flush was planned keeps theirs held.
    const candidates = [...heldByThread].filter(
      ([threadId]) => !atDesk(personByThread.get(threadId), nowMs),
    );
    for (const [threadId] of candidates) heldByThread.delete(threadId);
    if (heldByThread.size > 0) yield* scheduleHeldFlush(nowMs);
    const dueByPerson = new Map<PersonId | undefined, Array<HeldThreadAlert>>();
    for (const [threadId, held] of candidates) {
      // Re-checked now against the latest state published for the chat and its read watermark.
      const reason = !heldAlertStillDue(held, memoryByThread.get(threadId))
        ? "resolved"
        : heldAlertSeen(held, visitedAtByThread.get(threadId))
          ? "opened"
          : null;
      if (reason === null) {
        const personId = personByThread.get(threadId);
        dueByPerson.set(personId, [...(dueByPerson.get(personId) ?? []), held]);
      } else yield* Effect.logInfo("held phone alert dropped", { threadId, reason });
    }
    for (const [personId, due] of dueByPerson) {
      if (due.length <= MAX_SEPARATE_HELD_ALERTS) {
        yield* Effect.forEach(
          due,
          (held) =>
            sendToPhones(personId, agentAlert(held.state), {
              threadId: held.state.threadId,
              kind: held.kind,
              phase: held.state.phase,
              held: true,
            }),
          { discard: true },
        );
        continue;
      }
      yield* sendToPhones(personId, heldAlertsSummary(due.map((held) => held.state)), {
        kind: "summary",
        chats: due.length,
        held: true,
      });
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("held phone alerts could not be sent", { cause: Cause.pretty(cause) }),
    ),
  );

  /** Sends held alerts once their person's last "in use" report runs out; re-planned on reports. */
  const scheduleHeldFlush = Effect.fn("DirectPush.scheduleHeldFlush")(function* (nowMs: number) {
    const previous = flushTimer;
    flushTimer = undefined;
    if (previous !== undefined) yield* Fiber.interrupt(previous);
    if (heldByThread.size === 0) return;
    const untilMs = heldFlushAtMs(nowMs);
    if (untilMs === null) return;
    // Forked into the service's scope, so a window that closes mid-flush can't cut it short;
    // the report that ended the hold still waits for it.
    if (untilMs === nowMs) {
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

  // PutmanCode: iPhone Live Activities. One card per phone for its person's agents on this server.
  const liveThreads = new Map<ThreadId, LiveThreadState>();
  const liveSessions = new Map<string, LiveActivitySession>();
  // Per person, when the work last ended, so a finished card shows the result for a while.
  const liveWorkByPerson = new Map<
    PersonId | undefined,
    { readonly wasWorking: boolean; readonly endedAtMs: number | null }
  >();
  // ActivityKit ignores a push no newer than the card's content, so each one gets a later stamp.
  let lastLiveTimestamp = 0;
  const nextLiveTimestamp = (nowMs: number) => {
    lastLiveTimestamp = Math.max(Math.floor(nowMs / 1000), lastLiveTimestamp + 1);
    return lastLiveTimestamp;
  };

  const liveSessionFor = (token: string): LiveActivitySession => {
    const existing = liveSessions.get(token);
    if (existing !== undefined) return existing;
    const created: LiveActivitySession = {
      working: false,
      dismissed: false,
      startedAtMs: undefined,
      startFailed: false,
      sent: new Map(),
    };
    liveSessions.set(token, created);
    return created;
  };

  /** Rewrites one stored phone and returns it; a phone removed meanwhile is left alone. */
  const updateStoredDevice = (
    token: string,
    change: (device: StoredPushDevice) => StoredPushDevice,
  ) =>
    storeLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* loadDevices;
        const device = current.find((entry) => entry.token === token);
        if (device === undefined) return undefined;
        const changed = change(device);
        yield* saveDevices(current.map((entry) => (entry.token === token ? changed : entry)));
        return changed;
      }),
    );

  /**
   * Forgets cards by id and token, so a token the phone replaced meanwhile stays; returns how many
   * cards the phone still has.
   */
  const forgetLiveCards = (token: string, forgotten: ReadonlyArray<LiveCardRef>) =>
    updateStoredDevice(token, (stored) => ({
      ...stored,
      liveActivityCards: (stored.liveActivityCards ?? []).filter(
        (card) =>
          !forgotten.some(
            (gone) => gone.activityId === card.activityId && gone.pushToken === card.pushToken,
          ),
      ),
    })).pipe(Effect.map((stored) => stored?.liveActivityCards?.length ?? 0));

  const sendLive = (
    senders: Senders,
    device: StoredPushDevice,
    token: string,
    push: LiveActivityPush,
  ): Effect.Effect<LiveSendOutcome> => {
    if (senders.apns === null) return Effect.succeed("failed");
    return senders.apns
      .sendLiveActivity(
        {
          token,
          topic: device.appId ?? PUTMANCODE_IOS_APP_ID,
          environment: device.apnsEnvironment ?? "production",
        },
        push,
      )
      .pipe(
        Effect.retry({
          times: 2,
          schedule: Schedule.exponential("1 second"),
          while: (error) => error.status === null || error.status >= 500 || error.status === 429,
        }),
        Effect.map((result): LiveSendOutcome => (result.unregistered ? "unregistered" : "sent")),
        Effect.catchCause((cause) =>
          Effect.logWarning("Live Activity push failed", {
            event: push.event,
            device: tokenHint(device.token),
            cause: Cause.pretty(cause),
          }).pipe(Effect.as<LiveSendOutcome>("failed")),
        ),
      );
  };

  /** Sends the card's current content to each card on the phone that doesn't have it yet. */
  const updateLiveCards = Effect.fnUntraced(function* (input: {
    readonly senders: Senders;
    readonly device: StoredPushDevice;
    readonly session: LiveActivitySession;
    readonly cards: ReadonlyArray<StoredLiveActivityCard>;
    readonly aggregate: RelayAgentActivityAggregateState;
    readonly nowMs: number;
  }) {
    const { senders, device, session, aggregate, nowMs } = input;
    const props = liveActivityContentKey(aggregate);
    const attentionKey = liveActivityAttentionKey(aggregate);
    const goesStale = liveActivityGoesStale(aggregate);
    const minIntervalMs =
      device.liveActivities?.frequentUpdates === false ? LIVE_ACTIVITY_THROTTLED_INTERVAL_MS : 0;
    const gone: Array<LiveCardRef> = [];
    for (const card of input.cards) {
      if (card.pushToken === undefined) continue;
      const last = session.sent.get(card.pushToken);
      const changed = last?.props !== props;
      // Unchanged content is re-sent only to push back the stale date of working chats.
      if (
        !changed &&
        last !== undefined &&
        (!goesStale || nowMs - last.atMs < LIVE_ACTIVITY_REFRESH_MS)
      ) {
        continue;
      }
      const urgent = last === undefined || last.attentionKey !== attentionKey;
      // A routine change too soon after the last push waits for the next check.
      if (!urgent && changed && nowMs - last.atMs < minIntervalMs) continue;
      const outcome = yield* sendLive(
        senders,
        device,
        card.pushToken,
        liveActivityUpdatePush({ aggregate, nowSeconds: nextLiveTimestamp(nowMs), urgent }),
      );
      if (outcome === "sent") {
        session.sent.set(card.pushToken, { props, attentionKey, atMs: nowMs });
      } else if (outcome === "unregistered") {
        session.sent.delete(card.pushToken);
        gone.push({ activityId: card.activityId, pushToken: card.pushToken });
      }
    }
    return gone;
  });

  /** Starts, updates or ends one phone's card to match this server's agents. */
  const syncLiveDevice = Effect.fnUntraced(function* (input: {
    readonly senders: Senders;
    readonly device: StoredPushDevice;
    readonly base: RelayAgentActivityAggregateState | null;
    readonly working: boolean;
    readonly lingering: boolean;
    readonly nowMs: number;
  }) {
    const { senders, device, base, working, lingering, nowMs } = input;
    const registration = device.liveActivities;
    if (registration === undefined) return;
    const session = liveSessionFor(device.token);
    const aggregate = base === null ? null : withLiveActivityTitle(base, registration.title);
    const cards = device.liveActivityCards ?? [];
    const details = { device: tokenHint(device.token) };

    if (working && aggregate !== null) {
      if (!session.working) {
        session.working = true;
        session.dismissed = false;
        session.startFailed = false;
        if (startReportOverdue(session, nowMs)) session.startedAtMs = undefined;
      }
      if (cards.length > 0) {
        session.startedAtMs = undefined;
        const gone = yield* updateLiveCards({ senders, device, session, cards, aggregate, nowMs });
        if (gone.length === 0) return;
        // The person removed the card, or iOS ended it; no new one during this work.
        if ((yield* forgetLiveCards(device.token, gone)) === 0) session.dismissed = true;
        return;
      }
      if (session.dismissed || session.startFailed) return;
      if (session.startedAtMs !== undefined) {
        if (!startReportOverdue(session, nowMs)) return;
        session.startedAtMs = undefined;
        session.startFailed = true;
        yield* Effect.logInfo(
          "the phone never reported the Live Activity this server started",
          details,
        );
        return;
      }
      // Like the alerts held meanwhile, the card appears once its person leaves the computer.
      if (registration.startToken === undefined || atDesk(device.personId, nowMs)) return;
      const outcome = yield* sendLive(
        senders,
        device,
        registration.startToken,
        liveActivityStartPush({
          aggregate,
          link: registration.link,
          nowSeconds: nextLiveTimestamp(nowMs),
        }),
      );
      if (outcome === "sent") {
        session.startedAtMs = nowMs;
        yield* Effect.logInfo("Live Activity started on a phone", {
          ...details,
          activeAgents: aggregate.activeCount,
        });
      } else if (outcome === "unregistered") {
        const failedToken = registration.startToken;
        yield* updateStoredDevice(device.token, (stored) => {
          // The phone may have registered a new start token while this push was out.
          if (stored.liveActivities?.startToken !== failedToken) return stored;
          const { startToken: _gone, ...rest } = stored.liveActivities;
          return { ...stored, liveActivities: rest };
        });
      }
      return;
    }

    session.working = false;
    session.dismissed = false;
    session.startFailed = false;
    // A card started for that work that the phone hasn't reported yet still blocks another start.
    if (startReportOverdue(session, nowMs)) session.startedAtMs = undefined;
    if (cards.length === 0) return;
    if (lingering && aggregate !== null) {
      const gone = yield* updateLiveCards({ senders, device, session, cards, aggregate, nowMs });
      if (gone.length > 0) yield* forgetLiveCards(device.token, gone);
      return;
    }
    const finished: Array<LiveCardRef> = [];
    for (const card of cards) {
      const reportedMs = Date.parse(card.reportedAt);
      const ageMs = Number.isFinite(reportedMs) ? nowMs - reportedMs : Number.POSITIVE_INFINITY;
      if (card.pushToken === undefined) {
        // iOS never gave the phone this card's token, so it can't be reached; forget it in time.
        if (ageMs >= LIVE_ACTIVITY_START_REPORT_MS) {
          finished.push({ activityId: card.activityId, pushToken: undefined });
        }
        continue;
      }
      // A card the phone just started may be for work this server hasn't published yet.
      if (ageMs < LIVE_ACTIVITY_END_GRACE_MS && !session.sent.has(card.pushToken)) continue;
      const outcome = yield* sendLive(
        senders,
        device,
        card.pushToken,
        liveActivityEndPush({
          aggregate,
          nowSeconds: nextLiveTimestamp(nowMs),
          dismissAfterSeconds: aggregate === null ? 15 : 30,
        }),
      );
      if (outcome === "failed") continue;
      session.sent.delete(card.pushToken);
      finished.push({ activityId: card.activityId, pushToken: card.pushToken });
    }
    if (finished.length === 0) return;
    yield* Effect.logInfo("Live Activity ended on a phone", { ...details, cards: finished.length });
    yield* forgetLiveCards(device.token, finished);
  });

  const syncLiveActivitiesOnce = Effect.gen(function* () {
    const devices = (yield* loadDevices).filter(
      (device) => device.platform === "ios" && device.liveActivities !== undefined,
    );
    for (const token of liveSessions.keys()) {
      if (!devices.some((device) => device.token === token)) liveSessions.delete(token);
    }
    const senders = devices.length === 0 ? null : yield* cachedSenders;
    // Read after the waits above, so the card and the linger clock match the same moment.
    const nowMs = yield* Clock.currentTimeMillis;
    for (const [threadId, entry] of liveThreads) {
      if (isExpiredLiveThreadState(entry, nowMs)) {
        liveThreads.delete(threadId);
        if (!heldByThread.has(threadId)) personByThread.delete(threadId);
      }
    }
    if (senders === null || senders.apns === null) return;
    const people = new Set([...liveWorkByPerson.keys(), ...devices.map((d) => d.personId)]);
    const cardByPerson = new Map(
      [...people].map((personId) => {
        const base = makeLiveActivityAggregate({
          states: [...liveThreads]
            .filter(([threadId]) => personByThread.get(threadId) === personId)
            .map(([, entry]) => entry),
          nowMs,
        });
        const working = base !== null && base.activeCount > 0;
        const previous = liveWorkByPerson.get(personId);
        const endedAtMs = working
          ? null
          : previous?.wasWorking === true
            ? nowMs
            : (previous?.endedAtMs ?? null);
        liveWorkByPerson.set(personId, { wasWorking: working, endedAtMs });
        const lingering = endedAtMs !== null && nowMs - endedAtMs < LIVE_ACTIVITY_LINGER_MS;
        return [personId, { base, working, lingering }] as const;
      }),
    );
    yield* Effect.forEach(
      devices,
      (device) => {
        const card = cardByPerson.get(device.personId);
        return card === undefined
          ? Effect.void
          : syncLiveDevice({ senders, device, ...card, nowMs });
      },
      { concurrency: 4, discard: true },
    );
  });

  // Requests made during a sync share one more pass after it, so a burst of news sends once; each
  // caller returns once a pass that began after its request has finished.
  const liveSyncLock = yield* Semaphore.make(1);
  let liveSyncDirty = false;
  const requestLiveActivitySync: Effect.Effect<void> = Effect.suspend(() => {
    liveSyncDirty = true;
    return liveSyncLock.withPermits(1)(
      Effect.suspend(() => {
        if (!liveSyncDirty) return Effect.void;
        liveSyncDirty = false;
        return syncLiveActivitiesOnce;
      }),
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Live Activity sync failed", { cause: Cause.pretty(cause) }),
    ),
  );
  // Callers that must not wait on Apple, like alert publishing, get a sync in the background. One
  // waits for the lock at a time; requests meanwhile ride on the pass it runs.
  let liveSyncWaiting = false;
  const scheduleLiveActivitySync: Effect.Effect<void> = Effect.suspend(() => {
    liveSyncDirty = true;
    if (liveSyncWaiting) return Effect.void;
    liveSyncWaiting = true;
    let acquired = false;
    return liveSyncLock
      .withPermits(1)(
        Effect.suspend(() => {
          acquired = true;
          liveSyncWaiting = false;
          if (!liveSyncDirty) return Effect.void;
          liveSyncDirty = false;
          return syncLiveActivitiesOnce;
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Live Activity sync failed", { cause: Cause.pretty(cause) }),
        ),
        // Stopped before its turn: let the next request wait instead.
        Effect.ensuring(
          Effect.sync(() => {
            if (!acquired) liveSyncWaiting = false;
          }),
        ),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
  });

  // Lingering cards end, unreported starts give up and unchanged cards refresh on this beat.
  yield* Effect.sleep(LIVE_ACTIVITY_TICK).pipe(
    Effect.andThen(requestLiveActivitySync),
    Effect.forever,
    Effect.forkIn(scope),
  );

  const reportDeskPresence: DirectPush["Service"]["reportDeskPresence"] = Effect.fn(
    "DirectPush.reportDeskPresence",
  )(function* (input, personId) {
    const nowMs = yield* Clock.currentTimeMillis;
    const wasAtDesk = atDesk(personId, nowMs);
    // A window reports under its own session's person, so one id can't hold another's alerts.
    const clientKey = personId === undefined ? input.clientId : `${personId}:${input.clientId}`;
    deskReports.delete(clientKey);
    deskReports.set(clientKey, { active: input.active, atMs: nowMs, personId });
    // Windows that stopped reporting age out above; this caps a flood of fresh ids.
    while (deskReports.size > MAX_DESK_CLIENTS) {
      const oldest = deskReports.keys().next().value;
      if (oldest === undefined) break;
      deskReports.delete(oldest);
    }
    const nowAtDesk = atDesk(personId, nowMs);
    if (nowAtDesk !== wasAtDesk) {
      yield* Effect.logInfo(
        nowAtDesk
          ? "Stoke is in use on a computer; holding phone alerts"
          : "Stoke is no longer in use on a computer; phone alerts resume",
        { heldAlerts: heldByThread.size, ...(personId === undefined ? {} : { personId }) },
      );
    }
    // Leaving sends what was held at once; another "in use" report pushes the send back.
    if (heldByThread.size > 0) yield* scheduleHeldFlush(nowMs);
    // A Live Activity waiting for its person to leave the computer starts now.
    if (wasAtDesk && !nowAtDesk) yield* scheduleLiveActivitySync;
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

  const publishThreadAlert = Effect.fn("DirectPush.publishThreadAlert")(
    function* ({
      threadId,
      state,
    }: {
      readonly threadId: ThreadId;
      readonly state: RelayAgentActivityState | null;
    }) {
      const personId = personByThread.get(threadId);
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
      // The chat's person is looking at PutmanCode on a computer, so the phone waits. A newer
      // alert for the chat replaces the one held before it.
      if (atDesk(personId, nowMs)) {
        heldByThread.set(threadId, { kind, state });
        yield* Effect.logInfo("phone alert held back: Stoke is in use on a computer", {
          threadId,
          kind,
        });
        yield* scheduleHeldFlush(nowMs);
        return;
      }
      // Newer news replaces an alert still waiting for its flush.
      heldByThread.delete(threadId);
      yield* sendToPhones(personId, agentAlert(state), { threadId, kind, phase: state.phase });
    },
    (effect, { threadId }) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("phone alert publish failed", { threadId, cause: Cause.pretty(cause) }),
        ),
      ),
  );

  const publishThreadState: DirectPush["Service"]["publishThreadState"] = Effect.fn(
    "DirectPush.publishThreadState",
  )(function* (input) {
    const nowMs = yield* Clock.currentTimeMillis;
    if (input.state !== null) {
      if (input.personId === undefined) personByThread.delete(input.threadId);
      else personByThread.set(input.threadId, input.personId);
    }
    if (input.state === null) liveThreads.delete(input.threadId);
    else liveThreads.set(input.threadId, { state: input.state, receivedAtMs: nowMs });
    yield* publishThreadAlert(input);
    if (input.state === null && !heldByThread.has(input.threadId)) {
      personByThread.delete(input.threadId);
    }
    yield* scheduleLiveActivitySync;
  });

  const registerDevice: DirectPush["Service"]["registerDevice"] = (input, personId) =>
    storeLock
      .withPermits(1)(
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const current = yield* loadDevices;
          const existing = current.find((device) => device.token === input.token);
          // Only the owner may take over a phone that gets someone else's alerts.
          if (personId !== undefined && existing !== undefined && existing.personId !== personId) {
            return yield* new PushDeviceError({
              message:
                "This phone gets alerts for someone else on this server. Sign out of that account on the phone first.",
            });
          }
          const liveActivities = input.platform === "ios" ? input.liveActivities : undefined;
          // The same phone under a new alert token: its cards and their state come along.
          const previousOwner =
            existing === undefined && liveActivities?.startToken !== undefined
              ? current.find(
                  (device) =>
                    device.token !== input.token &&
                    device.personId === personId &&
                    device.liveActivities?.startToken === liveActivities.startToken,
                )
              : undefined;
          // A phone signed in as someone else now starts with no cards of theirs.
          const keptCards =
            (existing !== undefined && existing.personId === personId
              ? existing.liveActivityCards
              : undefined) ?? previousOwner?.liveActivityCards;
          const updated: StoredPushDevice = {
            token: input.token,
            platform: input.platform,
            ...(personId === undefined ? {} : { personId }),
            ...(input.platform === "ios" && input.appId !== undefined
              ? { appId: input.appId }
              : {}),
            ...(input.platform === "ios" && input.apnsEnvironment !== undefined
              ? { apnsEnvironment: input.apnsEnvironment }
              : {}),
            ...(input.label === undefined ? {} : { label: input.label }),
            ...(input.appVersion === undefined ? {} : { appVersion: input.appVersion }),
            registeredAt: existing?.registeredAt ?? now,
            lastSeenAt: now,
            ...(liveActivities === undefined
              ? {}
              : {
                  liveActivities: {
                    link: liveActivities.link,
                    ...(liveActivities.startToken === undefined
                      ? {}
                      : { startToken: liveActivities.startToken }),
                    ...(liveActivities.title === undefined ? {} : { title: liveActivities.title }),
                    ...(liveActivities.frequentUpdates === undefined
                      ? {}
                      : { frequentUpdates: liveActivities.frequentUpdates }),
                  },
                  ...(keptCards === undefined ? {} : { liveActivityCards: keptCards }),
                }),
          };
          // Newest first; a person's oldest phones fall off once they have the most. A phone whose alert
          // token changed keeps its old entry until then, so that entry gives up the Live Activity
          // start token it shared with this one.
          const next = [
            updated,
            ...current
              .filter((device) => device.token !== input.token)
              .map((device) =>
                liveActivities?.startToken !== undefined &&
                device.liveActivities?.startToken === liveActivities.startToken &&
                (personId === undefined || device.personId === personId)
                  ? withoutLiveActivities(device)
                  : device,
              ),
          ];
          yield* saveDevices(keepNewestPerPerson(next));
          const previousSession =
            previousOwner === undefined ? undefined : liveSessions.get(previousOwner.token);
          if (previousOwner !== undefined && previousSession !== undefined) {
            if (!liveSessions.has(input.token)) liveSessions.set(input.token, previousSession);
            liveSessions.delete(previousOwner.token);
          }
          if (existing === undefined) {
            yield* Effect.logInfo("phone registered for alerts", {
              device: tokenHint(input.token),
              platform: input.platform,
              label: input.label ?? null,
            });
          }
          yield* invalidateSenders;
          const senders = yield* cachedSenders;
          return {
            pushAvailable: canReach(senders, input.platform),
            ...(liveActivities === undefined ? {} : { liveActivities: senders.apns !== null }),
          };
        }),
      )
      .pipe(Effect.tap(() => scheduleLiveActivitySync));

  const unregisterDevice: DirectPush["Service"]["unregisterDevice"] = (input, personId) =>
    loadDevices.pipe(
      Effect.flatMap((current) =>
        current.some((device) => device.token === input.token && device.personId !== personId)
          ? Effect.void
          : removeTokens(new Set([input.token])),
      ),
      Effect.as({}),
    );

  const sendTest: DirectPush["Service"]["sendTest"] = Effect.fn("DirectPush.sendTest")(
    function* (input, personId) {
      const stored = (yield* loadDevices).find((device) => device.token === input.token);
      if (stored !== undefined && stored.personId !== personId) {
        return { sent: false, reason: "This phone is signed in as someone else on this server." };
      }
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

  const reportLiveActivities: DirectPush["Service"]["reportLiveActivities"] = (input, personId) =>
    storeLock
      .withPermits(1)(
        Effect.gen(function* () {
          const current = yield* loadDevices;
          const device = current.find(
            (entry) =>
              entry.token === input.deviceToken &&
              entry.platform === "ios" &&
              entry.personId === personId,
          );
          if (device?.liveActivities === undefined) return false;
          const now = DateTime.formatIso(yield* DateTime.now);
          const previous = device.liveActivityCards ?? [];
          const reported = new Map(input.activities.map((card) => [card.activityId, card]));
          const cards: Array<StoredLiveActivityCard> = [...reported.values()].map((card) => {
            const known = previous.find(
              (entry) => entry.activityId === card.activityId && entry.pushToken === card.pushToken,
            );
            return {
              activityId: card.activityId,
              ...(card.pushToken === undefined ? {} : { pushToken: card.pushToken }),
              reportedAt: known?.reportedAt ?? now,
            };
          });
          const session = liveSessionFor(device.token);
          // Gone during work: the person removed it, so no new one until the work is done.
          if (previous.length > 0 && cards.length === 0 && session.working) {
            session.dismissed = true;
            yield* Effect.logInfo("Live Activity removed on a phone", {
              device: tokenHint(device.token),
            });
          }
          if (cards.length > 0) session.startedAtMs = undefined;
          const unchanged =
            cards.length === previous.length &&
            cards.every((card, index) => {
              const before = previous[index];
              return (
                before !== undefined &&
                before.activityId === card.activityId &&
                before.pushToken === card.pushToken
              );
            });
          if (unchanged) return true;
          // A card belongs to one phone entry; an older entry for the same phone lets go of it.
          yield* saveDevices(
            current.map((entry) => {
              if (entry.token === device.token) return { ...entry, liveActivityCards: cards };
              const kept = entry.liveActivityCards?.filter(
                (card) => !reported.has(card.activityId),
              );
              return kept === undefined || kept.length === entry.liveActivityCards?.length
                ? entry
                : { ...entry, liveActivityCards: kept };
            }),
          );
          return true;
        }),
      )
      .pipe(
        Effect.tap((known) => (known ? scheduleLiveActivitySync : Effect.void)),
        Effect.flatMap((known) =>
          known
            ? Effect.map(cachedSenders, (senders) => ({ liveActivities: senders.apns !== null }))
            : Effect.succeed({ liveActivities: false }),
        ),
      );

  return {
    service: DirectPush.of({
      isActive,
      registerDevice,
      unregisterDevice,
      sendTest,
      reportDeskPresence,
      reportLiveActivities,
      noteThreadVisit,
      publishThreadState,
      sendAlert: Effect.fn("DirectPush.sendAlert")(function* (input) {
        yield* sendToPhones(input.personId, input.alert, { tag: input.alert.tag });
      }),
    }),
    syncLiveActivities: requestLiveActivitySync,
  };
});

const make = makeWithLiveActivitySync.pipe(Effect.map(({ service }) => service));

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
    sendAlert: Effect.fn("DirectPush.sendAlert")(() => Effect.void),
  }),
);
