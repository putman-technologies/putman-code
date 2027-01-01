import {
  CommandId,
  type ComputerAppAnswer,
  ComputerToolError,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";
import * as DesktopComputerChannel from "./DesktopComputerChannel.ts";

/**
 * Who may use this Mac's screen and when. One agent at a time works an app (or the whole screen),
 * the user can stop them all at once from the desktop app, the user's choice of apps holds, and an
 * agent that would type into whatever the user just brought forward is held back.
 */

/** An agent using the computer: a chat here, a chat in a linked environment, or a client. */
export interface ComputerAgent {
  /** Stable for the chat. */
  readonly key: string;
  /** How the user knows it, such as the chat's title. */
  readonly label: string;
  /** A chat on this machine, which Stop also stops. */
  readonly thread?: { readonly threadId: ThreadId; readonly projectId: ProjectId } | undefined;
}

export interface ComputerUse {
  /** Background mode's app, or null for the whole screen. */
  readonly app: string | null;
  /** The app the call sees or acts in: the background app, or the screen's front app. */
  readonly reaches: string | null;
  /** Input rather than looking. Only input takes the lock. */
  readonly input: boolean;
  readonly requireFree?: boolean;
}

export class ComputerSession extends Context.Service<
  ComputerSession,
  {
    /** Checks Stop, the user's app choices and, for input, takes the agent's lock. */
    readonly begin: (
      agent: ComputerAgent,
      use: ComputerUse,
    ) => Effect.Effect<void, ComputerToolError>;
    /** Remembers the front app the agent's latest screenshot showed. */
    readonly sawFront: (agent: ComputerAgent, front: string | null) => Effect.Effect<void>;
    /** Whole-screen input only: fails if the front app changed since the agent last looked. */
    readonly checkFront: (
      agent: ComputerAgent,
      front: string | null,
    ) => Effect.Effect<void, ComputerToolError>;
    /** Shows the agent at work, at `point` (global display points) when it used the pointer. */
    readonly working: (
      agent: ComputerAgent,
      app: string | null,
      point: { readonly x: number; readonly y: number } | null,
    ) => Effect.Effect<void>;
    /** Runs `effect` until it ends or the user presses Stop, which interrupts it. */
    readonly guard: <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ComputerToolError, R>;
    /** What the desktop app's Stop does. */
    readonly stop: Effect.Effect<void>;
    /** The chats on this machine each Stop caught at work, to stop their turns too. */
    readonly stopped: Stream.Stream<ReadonlyArray<NonNullable<ComputerAgent["thread"]>>>;
  }
>()("t3/computer/ComputerSession") {}

// An agent keeps its app this long after its last action, so a slow model's next step finds it free.
const LEASE_MS = 60_000;
// After Stop, every call is refused this long, so agents end their turns instead of carrying on.
const STOPPED_MS = 60_000;
// The badge (and its Stop shortcut) stays this long after the last action, through a model's pauses.
const IDLE_MS = 30_000;
// How long the Mac's question about an app waits for the user.
const ASK_TIMEOUT = "90 seconds";

const fold = (app: string) =>
  app
    .trim()
    .toLowerCase()
    .replace(/\.app$/, "");

const secondsLeft = (millis: number) => Math.max(1, Math.ceil(millis / 1000));

interface Lease {
  readonly agent: ComputerAgent;
  readonly app: string | null;
  readonly at: number;
}

const make = Effect.gen(function* () {
  const settings = yield* Settings.ServerSettingsService;
  const desktop = yield* DesktopComputerChannel.DesktopComputerChannel;
  const scope = yield* Scope.Scope;
  const allowLock = yield* Semaphore.make(1);
  const stoppedThreads =
    yield* PubSub.unbounded<ReadonlyArray<NonNullable<ComputerAgent["thread"]>>>();

  const leases = new Map<string, Lease>();
  const fronts = new Map<string, string | null>();
  const allowedOnce = new Set<string>();
  const asking = new Map<string, Deferred.Deferred<ComputerAppAnswer>>();
  const answers = new Map<string, Deferred.Deferred<ComputerAppAnswer>>();
  let stoppedUntil = 0;
  let stopSignal = yield* Deferred.make<void>();
  let idleFiber: Fiber.Fiber<void> | undefined;
  let shown = false;
  let questions = 0;

  const stoppedError = (now: number) =>
    new ComputerToolError({
      code: "stopped",
      reason: `The user pressed Stop on the Mac. Stop using the computer now: end your turn and tell the user what you were doing. It works again in ${secondsLeft(stoppedUntil - now)} seconds, if the user asks you to go on.`,
    });

  const conflict = (agent: ComputerAgent, app: string | null, now: number) => {
    for (const lease of leases.values()) {
      if (lease.agent.key === agent.key || now - lease.at > LEASE_MS) continue;
      if (lease.app === null || app === null || fold(lease.app) === fold(app)) return lease;
    }
    return undefined;
  };

  const show = Effect.fn("ComputerSession.show")(function* (
    agent: ComputerAgent,
    app: string | null,
    point: { readonly x: number; readonly y: number } | null,
  ) {
    if (!desktop.available) return;
    shown = true;
    yield* desktop.send({ type: "active", agent: agent.label, app, point });
    if (idleFiber !== undefined) yield* Fiber.interrupt(idleFiber);
    idleFiber = yield* Effect.sleep(IDLE_MS).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          shown = false;
          return desktop.send({ type: "idle" });
        }),
      ),
      Effect.forkIn(scope),
    );
  });

  const ask = Effect.fn("ComputerSession.ask")(function* (agent: ComputerAgent, app: string) {
    if (!desktop.available) {
      return yield* new ComputerToolError({
        code: "app_not_allowed",
        reason: `The user lets agents use only apps they allow, and ${app} isn't one. This Mac can't ask them now. Ask the user to allow ${app} in Stoke's Settings → Devices → Computer use.`,
      });
    }
    const key = `${agent.key}\u0000${fold(app)}`;
    const existing = asking.get(key);
    if (existing !== undefined) return yield* Deferred.await(existing);
    const answer = yield* Deferred.make<ComputerAppAnswer>();
    questions += 1;
    const requestId = `computer-app-${yield* Clock.currentTimeMillis}-${questions}`;
    asking.set(key, answer);
    answers.set(requestId, answer);
    const result = yield* desktop.send({ type: "askApp", requestId, agent: agent.label, app }).pipe(
      Effect.andThen(Deferred.await(answer)),
      Effect.timeoutOption(ASK_TIMEOUT),
      Effect.ensuring(
        Effect.gen(function* () {
          asking.delete(key);
          answers.delete(requestId);
          // An interrupted or expired question must also release any same-chat waiters.
          if (yield* Deferred.succeed(answer, "deny")) {
            yield* desktop.send({ type: "cancelAsk", requestId });
          }
        }),
      ),
    );
    if (Option.isNone(result)) {
      return yield* new ComputerToolError({
        code: "app_not_allowed",
        reason: `The Mac asked the user whether you may use ${app}, and nobody answered. Ask the user to answer on the Mac, or to allow ${app} in Stoke's Settings → Devices → Computer use.`,
      });
    }
    return result.value;
  });

  const checkApp = Effect.fn("ComputerSession.checkApp")(function* (
    agent: ComputerAgent,
    app: string,
  ) {
    const current = yield* settings.getSettings.pipe(
      Effect.map((value) => value.computerUse),
      Effect.orElseSucceed(() => undefined),
    );
    if (current === undefined) return;
    const name = fold(app);
    if (current.blockedApps.some((blocked) => fold(blocked) === name)) {
      return yield* new ComputerToolError({
        code: "app_not_allowed",
        reason: `The user doesn't let agents use ${app} (Stoke's Settings → Devices → Computer use). Don't try to get around it; tell the user if the task needs ${app}.`,
      });
    }
    if (current.appAccess !== "ask") return;
    if (current.allowedApps.some((allowed) => fold(allowed) === name)) return;
    if (allowedOnce.has(`${agent.key}\u0000${name}`)) return;
    const answer = yield* ask(agent, app);
    if (answer === "deny") {
      return yield* new ComputerToolError({
        code: "app_not_allowed",
        reason: `The user said no to agents using ${app}. Don't try again in this task unless they ask.`,
      });
    }
    if (answer === "once") {
      allowedOnce.add(`${agent.key}\u0000${name}`);
      return;
    }
    // Not inside withSettingsSnapshot: it holds the lock updateSettings takes.
    yield* allowLock
      .withPermits(1)(
        Effect.gen(function* () {
          const latest = yield* settings.getSettings;
          if (latest.computerUse.allowedApps.some((allowed) => fold(allowed) === name)) return;
          yield* settings.updateSettings({
            computerUse: { allowedApps: [...latest.computerUse.allowedApps, app.trim()] },
          });
        }),
      )
      .pipe(Effect.ignore);
  });

  const begin = Effect.fn("ComputerSession.begin")(function* (
    agent: ComputerAgent,
    use: ComputerUse,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (now < stoppedUntil) return yield* stoppedError(now);
    if (use.reaches !== null) yield* checkApp(agent, use.reaches);
    if (!use.input && !use.requireFree) return;
    const held = conflict(agent, use.app, now);
    if (held !== undefined) {
      return yield* new ComputerToolError({
        code: "busy",
        reason: `Another agent ("${held.agent.label}") is using ${held.app ?? "the whole screen"} on this Mac. Wait a minute and try again${use.app === null ? "" : ", or work in a different app"}.`,
      });
    }
    if (!use.input) return;
    leases.set(agent.key, { agent, app: use.app, at: now });
    yield* show(agent, use.app, null);
  });

  const sawFront = (agent: ComputerAgent, front: string | null) =>
    Effect.sync(() => {
      fronts.set(agent.key, front);
    });

  const checkFront = Effect.fn("ComputerSession.checkFront")(function* (
    agent: ComputerAgent,
    front: string | null,
  ) {
    const seen = fronts.get(agent.key);
    if (seen === undefined || seen === null || front === null || seen === front) return;
    return yield* new ComputerToolError({
      code: "front_app_changed",
      reason: `${front} is in front now, not ${seen} as in your last screenshot: the user may be using the Mac. Take a new screenshot before acting, or pass app: "${seen}" to keep working in ${seen} in the background.`,
    });
  });

  const working = Effect.fn("ComputerSession.working")(function* (
    agent: ComputerAgent,
    app: string | null,
    point: { readonly x: number; readonly y: number } | null,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const lease = leases.get(agent.key);
    if (lease !== undefined) leases.set(agent.key, { ...lease, at: now });
    yield* show(agent, app, point);
  });

  const guard = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const signal = stopSignal;
      return Effect.raceFirst(
        effect,
        Deferred.await(signal).pipe(
          Effect.andThen(Clock.currentTimeMillis),
          Effect.flatMap((now) => Effect.fail(stoppedError(now))),
        ),
      );
    });

  const stop = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    stoppedUntil = now + STOPPED_MS;
    const signal = stopSignal;
    stopSignal = yield* Deferred.make<void>();
    yield* Deferred.succeed(signal, undefined);
    const stopping = [...leases.values()].filter((lease) => now - lease.at <= LEASE_MS);
    leases.clear();
    allowedOnce.clear();
    if (idleFiber !== undefined) yield* Fiber.interrupt(idleFiber);
    if (shown && desktop.available) yield* desktop.send({ type: "idle" });
    shown = false;
    const caught = stopping.flatMap((lease) =>
      lease.agent.thread === undefined ? [] : [lease.agent.thread],
    );
    if (caught.length > 0) yield* PubSub.publish(stoppedThreads, caught);
  }).pipe(Effect.withSpan("ComputerSession.stop"));

  yield* desktop.events.pipe(
    Stream.runForEach((event) => {
      if (event.type === "stop") return stop;
      const answer = answers.get(event.requestId);
      return answer === undefined ? Effect.void : Deferred.succeed(answer, event.answer);
    }),
    Effect.forkIn(scope),
  );

  return ComputerSession.of({
    begin,
    sawFront,
    checkFront,
    working,
    guard,
    stop,
    stopped: Stream.fromPubSub(stoppedThreads),
  });
});

export const layer = Layer.effect(ComputerSession, make);

/** Stops the turns of chats on this machine that were using the computer when the user pressed Stop. */
export const interruptOnStop = Effect.gen(function* () {
  const session = yield* Effect.serviceOption(ComputerSession);
  if (Option.isNone(session)) return;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  yield* session.value.stopped.pipe(
    Stream.runForEach((caught) =>
      Effect.forEach(
        caught,
        (thread) =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) =>
              threads.interruptThread({
                projectId: thread.projectId,
                threadId: thread.threadId,
                commandId: CommandId.make(`command:computer-stop:${thread.threadId}:${now}`),
                reason: "The user pressed Stop on the Mac's computer-use badge",
              }),
            ),
            Effect.ignore,
          ),
        { discard: true },
      ),
    ),
    Effect.forkScoped,
  );
});
