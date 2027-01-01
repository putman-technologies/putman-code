import { describe, expect, it } from "@effect/vitest";
import {
  type DesktopComputerCommand,
  type DesktopComputerEvent,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Settings from "../serverSettings.ts";
import { type ComputerAgent, ComputerSession, layer as sessionLayer } from "./ComputerSession.ts";
import { DesktopComputerChannel } from "./DesktopComputerChannel.ts";

type SettingsOverrides = Parameters<typeof Settings.layerTest>[0];

const mail: ComputerAgent = {
  key: "thread:mail",
  label: "Answer email",
  thread: { threadId: "thread-mail" as ThreadId, projectId: "project-1" as ProjectId },
};
const notes: ComputerAgent = { key: "thread:notes", label: "Tidy notes" };

/** A desktop app that records what the server shows and lets a test press its buttons. */
const makeDesktop = Effect.gen(function* () {
  const sent: DesktopComputerCommand[] = [];
  const events = yield* PubSub.unbounded<DesktopComputerEvent>();
  const channel = DesktopComputerChannel.of({
    available: true,
    send: (command) => Effect.sync(() => void sent.push(command)),
    events: Stream.fromPubSub(events),
  });
  return { sent, events, channel };
});

const withSession = <A, E>(
  test: (tools: {
    readonly session: ComputerSession["Service"];
    readonly sent: DesktopComputerCommand[];
    readonly press: (event: DesktopComputerEvent) => Effect.Effect<void>;
    readonly settings: Settings.ServerSettingsService["Service"];
  }) => Effect.Effect<A, E, ComputerSession | Settings.ServerSettingsService>,
  overrides: SettingsOverrides = {},
) =>
  Effect.gen(function* () {
    const desktop = yield* makeDesktop;
    const settingsLayer = Settings.layerTest(overrides);
    return yield* Effect.gen(function* () {
      const session = yield* ComputerSession;
      const settings = yield* Settings.ServerSettingsService;
      // Let the session subscribe to the desktop's events.
      yield* Effect.yieldNow;
      return yield* test({
        session,
        sent: desktop.sent,
        settings,
        press: (event) => PubSub.publish(desktop.events, event).pipe(Effect.andThen(settleFibers)),
      });
    }).pipe(
      Effect.provide(
        Layer.provideMerge(
          sessionLayer.pipe(Layer.provide(Layer.succeed(DesktopComputerChannel, desktop.channel))),
          settingsLayer,
        ),
      ),
    );
  });

const failureCode = <A, E extends { readonly code?: string }>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit)
    ? exit.cause.reasons.flatMap((reason) => (reason._tag === "Fail" ? [reason.error.code] : []))[0]
    : undefined;

// Lets forked fibers run up to their next wait.
const settleFibers = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, {
  discard: true,
});

const screenInput = { app: null, reaches: "Safari", input: true } as const;

describe("ComputerSession", () => {
  it.effect("lets one agent at a time use the whole screen, but anyone look", () =>
    withSession(({ session, sent }) =>
      Effect.gen(function* () {
        yield* session.begin(mail, screenInput);
        expect(sent).toContainEqual({
          type: "active",
          agent: "Answer email",
          app: null,
          point: null,
        });
        const busy = yield* session.begin(notes, screenInput).pipe(Effect.exit);
        expect(failureCode(busy)).toBe("busy");
        yield* session.begin(notes, { ...screenInput, input: false });
        expect(
          failureCode(
            yield* session
              .begin(notes, { ...screenInput, input: false, requireFree: true })
              .pipe(Effect.exit),
          ),
        ).toBe("busy");
        // The same agent keeps going.
        yield* session.begin(mail, screenInput);
      }),
    ),
  );

  it.effect("lets agents work different apps in the background side by side", () =>
    withSession(({ session }) =>
      Effect.gen(function* () {
        yield* session.begin(mail, { app: "Mail", reaches: "Mail", input: true });
        yield* session.begin(notes, { app: "Notes", reaches: "Notes", input: true });
        const sameApp = yield* session
          .begin(notes, { app: "mail.app", reaches: "mail.app", input: true })
          .pipe(Effect.exit);
        expect(failureCode(sameApp)).toBe("busy");
        const wholeScreen = yield* session.begin(notes, screenInput).pipe(Effect.exit);
        expect(failureCode(wholeScreen)).toBe("busy");
      }),
    ),
  );

  it.effect("frees an app a minute after its agent's last action", () =>
    withSession(({ session }) =>
      Effect.gen(function* () {
        yield* session.begin(mail, screenInput);
        yield* TestClock.adjust("30 seconds");
        yield* session.working(mail, null, { x: 10, y: 20 });
        yield* TestClock.adjust("45 seconds");
        expect(failureCode(yield* session.begin(notes, screenInput).pipe(Effect.exit))).toBe(
          "busy",
        );
        yield* TestClock.adjust("16 seconds");
        yield* session.begin(notes, screenInput);
      }),
    ),
  );

  it.effect(
    "Stop interrupts what agents do, refuses them for a minute, and names local chats",
    () =>
      withSession(({ session, press, sent }) =>
        Effect.gen(function* () {
          const stopped = yield* session.stopped.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* session.begin(mail, screenInput);
          const working = yield* session.guard(Effect.never).pipe(Effect.forkChild);
          yield* Effect.yieldNow;
          yield* press({ type: "stop" });
          const interrupted = yield* Fiber.await(working);
          expect(failureCode(interrupted)).toBe("stopped");
          expect(sent.at(-1)).toEqual({ type: "idle" });
          expect([...(yield* Fiber.join(stopped))]).toEqual([[mail.thread]]);
          expect(failureCode(yield* session.begin(notes, screenInput).pipe(Effect.exit))).toBe(
            "stopped",
          );
          expect(
            failureCode(
              yield* session.begin(notes, { ...screenInput, input: false }).pipe(Effect.exit),
            ),
          ).toBe("stopped");
          yield* TestClock.adjust("61 seconds");
          // The lock went with Stop, so another agent may start.
          yield* session.begin(notes, screenInput);
        }),
      ),
  );

  it.effect("never lets agents use a blocked app", () =>
    withSession(
      ({ session }) =>
        Effect.gen(function* () {
          const exit = yield* session
            .begin(mail, { app: null, reaches: "Messages", input: false })
            .pipe(Effect.exit);
          expect(failureCode(exit)).toBe("app_not_allowed");
        }),
      { computerUse: { blockedApps: ["messages.app"] } },
    ),
  );

  it.effect("in ask mode, asks the Mac once per app, and remembers Always allow", () =>
    withSession(
      ({ session, sent, press, settings }) =>
        Effect.gen(function* () {
          const asking = yield* session.begin(mail, screenInput).pipe(Effect.forkChild);
          yield* settleFibers;
          const question = sent.find((command) => command.type === "askApp");
          expect(question).toMatchObject({ type: "askApp", agent: "Answer email", app: "Safari" });
          if (question?.type !== "askApp") return;
          yield* press({ type: "appAnswer", requestId: question.requestId, answer: "always" });
          yield* Fiber.join(asking);
          expect((yield* settings.getSettings).computerUse.allowedApps).toEqual(["Safari"]);
          // Allowed now: no second question, for any agent.
          const asked = sent.filter((command) => command.type === "askApp").length;
          yield* session.begin(notes, { ...screenInput, input: false });
          expect(sent.filter((command) => command.type === "askApp").length).toBe(asked);
        }),
      { computerUse: { appAccess: "ask" } },
    ),
  );

  it.effect("in ask mode, Allow once holds for that chat only, and Don't allow refuses", () =>
    withSession(
      ({ session, sent, press }) =>
        Effect.gen(function* () {
          const answer = (agent: ComputerAgent, choice: "once" | "deny") =>
            Effect.gen(function* () {
              const before = sent.length;
              const fiber = yield* session
                .begin(agent, { app: "Notes", reaches: "Notes", input: false })
                .pipe(Effect.exit, Effect.forkChild);
              yield* settleFibers;
              const question = sent.slice(before).find((command) => command.type === "askApp");
              if (question?.type !== "askApp") throw new Error("The Mac wasn't asked.");
              yield* press({ type: "appAnswer", requestId: question.requestId, answer: choice });
              return yield* Fiber.join(fiber);
            });
          expect(Exit.isSuccess(yield* answer(mail, "once"))).toBe(true);
          const again = sent.length;
          yield* session.begin(mail, { app: "Notes", reaches: "Notes", input: false });
          expect(sent.slice(again).some((command) => command.type === "askApp")).toBe(false);
          expect(failureCode(yield* answer(notes, "deny"))).toBe("app_not_allowed");
        }),
      { computerUse: { appAccess: "ask" } },
    ),
  );

  it.effect(
    "keeps simultaneous Allow once prompts separate and dismisses pending prompts on Stop",
    () =>
      withSession(
        ({ session, sent, press }) =>
          Effect.gen(function* () {
            const look = (agent: ComputerAgent) =>
              session
                .guard(session.begin(agent, { ...screenInput, input: false }))
                .pipe(Effect.exit, Effect.forkChild);
            const first = yield* look(mail);
            const second = yield* look(notes);
            yield* settleFibers;
            const questions = sent.filter((command) => command.type === "askApp");
            expect(questions).toHaveLength(2);
            const mailAsk = questions.find((question) => question.agent === mail.label)!;
            const notesAsk = questions.find((question) => question.agent === notes.label)!;
            yield* press({ type: "appAnswer", requestId: mailAsk.requestId, answer: "once" });
            expect(Exit.isSuccess(yield* Fiber.join(first))).toBe(true);
            yield* press({ type: "stop" });
            expect(failureCode(yield* Fiber.join(second))).toBe("stopped");
            expect(sent).toContainEqual({ type: "cancelAsk", requestId: notesAsk.requestId });
          }),
        { computerUse: { appAccess: "ask" } },
      ),
  );

  it.effect("holds back whole-screen input after the user brings another app forward", () =>
    withSession(({ session }) =>
      Effect.gen(function* () {
        yield* session.sawFront(mail, "Safari");
        yield* session.checkFront(mail, "Safari");
        const exit = yield* session.checkFront(mail, "Terminal").pipe(Effect.exit);
        expect(failureCode(exit)).toBe("front_app_changed");
        // An agent that hasn't looked yet has nothing to compare.
        yield* session.checkFront(notes, "Terminal");
      }),
    ),
  );
});
