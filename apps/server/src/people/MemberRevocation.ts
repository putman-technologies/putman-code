import {
  CommandId,
  type OrchestrationV2RunStatus,
  type PersonId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as DraftTerminals from "../terminal/DraftTerminals.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as People from "./People.ts";
import { canSeeProject } from "./visibility.ts";

const LIVE_RUN: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

/**
 * Stops what a member left running where they lost access: their turns and terminals in the
 * threads of a project no longer shared with them, and all of theirs once they are removed.
 */
export const start = Effect.gen(function* () {
  const people = yield* People.People;
  const engine = yield* Orchestrator.OrchestratorV2;
  const terminals = yield* TerminalManager.TerminalManager;
  const drafts = yield* DraftTerminals.DraftTerminals;
  const random = yield* SecureRandom.SecureRandom;

  const logFailure =
    (message: string, fields: Record<string, unknown>) =>
    <E>(cause: Cause.Cause<E>): Effect.Effect<void, E> =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(message, { ...fields, cause: Cause.pretty(cause) });

  const stopThread = Effect.fn("MemberRevocation.stopThread")(function* (threadId: ThreadId) {
    const { runs } = yield* engine.getThreadRecords(threadId, ["runs"]);
    // Stop holds the queue as well, so a queued message does not start a new turn.
    if (runs.some((run) => LIVE_RUN.has(run.status))) {
      const uuid = yield* random.uuidV4();
      yield* engine.dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`server:member-access-lost:${threadId}:${uuid}`),
        threadId,
        reason: "The person who started this thread no longer has access to its project.",
      });
    }
    yield* terminals.close({ threadId });
  });

  const stopLostWork = Effect.fn("MemberRevocation.stopLostWork")(function* (personId: PersonId) {
    const view = yield* people.memberView(personId);
    const lost = (yield* people.threadsOf(personId)).filter(
      (thread) => !canSeeProject(view, thread.projectId),
    );
    yield* Effect.forEach(
      lost,
      ({ threadId }) =>
        stopThread(threadId).pipe(
          Effect.catchCause(logFailure("could not stop a member's thread", { threadId })),
        ),
      { discard: true },
    );
    // A draft names no project yet, so losing any project closes the member's draft terminals.
    const opened = yield* drafts.openedBy(personId);
    const started = yield* people.threadOwners(opened);
    yield* Effect.forEach(
      opened.filter((threadId) => !started.has(threadId)),
      (threadId) =>
        terminals
          .close({ threadId })
          .pipe(
            Effect.catchCause(
              logFailure("could not close a member's draft terminal", { threadId }),
            ),
          ),
      { discard: true },
    );
  });

  yield* people.changes.pipe(
    Stream.filter((change) => change.type === "removed" || change.type === "unshared"),
    Stream.runForEach(({ personId }) =>
      personId === undefined
        ? Effect.void
        : stopLostWork(personId).pipe(
            Effect.catchCause(
              logFailure("could not stop a member's work after losing access", { personId }),
            ),
          ),
    ),
    // Subscribed before `start` returns, so no change after it is missed.
    Effect.forkScoped({ startImmediately: true }),
  );
});

export const layer = Layer.effectDiscard(start);
