// What the playbook needs from the rest of the server: the reader its library comes from,
// and threads for the runs a person approved. Narrow on purpose, so the service can be tested
// against in-memory versions and cannot reach anything else.
import {
  CommandId,
  MessageId,
  SourceControlProviderKind,
  ThreadId,
  type ModelSelection,
  type PlaybookAssessmentStatus,
  type ProjectId,
  type RunId,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import type { RepositoryContents } from "@t3tools/source-control-core/server/driver";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import { playbookHostKind } from "./playbookAccess.ts";

export class PlaybookSource extends Context.Service<
  PlaybookSource,
  {
    /** The reader for `host` with the server's own credential; null when this build has none. */
    readonly contents: (host: string) => Effect.Effect<RepositoryContents | null>;
  }
>()("t3/playbook/playbookPorts/PlaybookSource") {}

export const layerSource = Layer.effect(
  PlaybookSource,
  Effect.gen(function* () {
    const drivers = yield* SourceControlDrivers;
    return PlaybookSource.of({
      contents: Effect.fn("PlaybookSource.contents")(function* (host) {
        const kind = playbookHostKind(host);
        if (kind === null) return null;
        const driver = yield* drivers.get(SourceControlProviderKind.make(kind));
        return driver?.repositoryContents ?? null;
      }),
    });
  }),
);

export class PlaybookRunError extends Schema.TaggedError<PlaybookRunError>()("PlaybookRunError", {
  operation: Schema.Literals(["launch", "reply", "thread"]),
  cause: Schema.Defect(),
}) {}

export interface PlaybookRunLaunch {
  readonly executionId: string;
  readonly projectId: ProjectId;
  readonly title: string;
  /** The filled-in prompt the person approved, sent as the thread's first message. */
  readonly prompt: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
}

export interface PlaybookRunRef {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
}

export class PlaybookRuns extends Context.Service<
  PlaybookRuns,
  {
    /** Starts the run's thread. Asked again for the same execution, it finds the one it started. */
    readonly launch: (
      input: PlaybookRunLaunch,
    ) => Effect.Effect<
      { readonly threadId: ThreadId; readonly runId: RunId | null },
      PlaybookRunError
    >;
    /** Returns once any of `runs` may have ended, and after `atMost` at the latest. */
    readonly waitForAny: (
      runs: ReadonlyArray<PlaybookRunRef>,
      atMost: Duration.Duration,
    ) => Effect.Effect<void>;
    readonly interrupt: (run: PlaybookRunRef) => Effect.Effect<void>;
    /** A completed run's final reply; null while the run has not completed. */
    readonly reply: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<string | null, PlaybookRunError>;
    /** An assessment stopped to wait for a person, or ended. Carries no prompt or finding. */
    readonly assessmentChanged: (
      assessmentId: string,
      status: PlaybookAssessmentStatus,
    ) => Effect.Effect<void>;
    /** The project a thread is in, or null when it does not exist (yet). */
    readonly threadOf: (
      threadId: ThreadId,
    ) => Effect.Effect<
      { readonly projectId: ProjectId; readonly deleted: boolean } | null,
      PlaybookRunError
    >;
  }
>()("t3/playbook/playbookPorts/PlaybookRuns") {}

const runError = (operation: PlaybookRunError["operation"]) => (cause: unknown) =>
  new PlaybookRunError({ operation, cause });

// A wait that returns at once (a thread with no run yet) must not spin the coordinator.
const SETTLE = Duration.millis(250);

export const layerRuns = Layer.effect(
  PlaybookRuns,
  Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    return PlaybookRuns.of({
      launch: Effect.fn("PlaybookRuns.launch")(function* (input) {
        // Ids derive from the execution, so a launch repeated after a restart is the same one.
        const id = `playbook:${input.executionId}`;
        const messageId = MessageId.make(id);
        const launched = yield* launches
          .launch({
            commandId: CommandId.make(id),
            threadId: ThreadId.make(id),
            projectId: input.projectId,
            title: input.title,
            titleRenamed: true,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: { messageId, text: input.prompt, attachments: [] },
            // A person reviewed and approved this prompt; it runs under their approval mode.
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(Effect.mapError(runError("launch")));
        const run = launched.projection.runs.find(
          (candidate) => candidate.userMessageId === messageId,
        );
        return { threadId: launched.threadId, runId: run?.id ?? null };
      }),
      waitForAny: Effect.fn("PlaybookRuns.waitForAny")(function* (runs, atMost) {
        yield* Effect.raceAll([
          ...runs.map((run) =>
            threads
              .waitForThread({
                projectId: run.projectId,
                threadId: run.threadId,
                ...(run.runId === null ? {} : { runId: run.runId }),
                timeoutMs: Duration.toMillis(atMost),
              })
              .pipe(Effect.ignore),
          ),
          Effect.sleep(atMost),
        ]);
        yield* Effect.sleep(SETTLE);
      }),
      interrupt: Effect.fn("PlaybookRuns.interrupt")(function* (run) {
        const at = DateTime.toEpochMillis(yield* DateTime.now);
        yield* threads
          .interruptThread({
            projectId: run.projectId,
            threadId: run.threadId,
            commandId: CommandId.make(`playbook:interrupt:${run.threadId}:${at}`),
            reason: "Its Engineering Playbook assessment was cancelled",
            ...(run.runId === null ? {} : { runId: run.runId, followRestart: true }),
          })
          .pipe(Effect.ignore);
      }),
      reply: Effect.fn("PlaybookRuns.reply")(
        function* (threadId, runId) {
          const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], { runIds: [runId] });
          const run = runs.find((candidate) => candidate.id === runId);
          if (run === undefined || run.status !== "completed") return null;
          const records = yield* threads.getThreadRecords(
            threadId,
            ["messages", "turnItems", "providerTurns"],
            {
              messageRoles: ["assistant"],
              messageRunIds: [run.id],
              turnItemRunId: run.id,
              turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
              providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
            },
          );
          return subagentResultForRun(records, run).text;
        },
        Effect.mapError(runError("reply")),
      ),
      assessmentChanged: Effect.fn("PlaybookRuns.assessmentChanged")(
        function* (assessmentId, status) {
          yield* Effect.logInfo("Engineering Playbook assessment changed", {
            assessmentId,
            status,
          });
        },
      ),
      threadOf: Effect.fn("PlaybookRuns.threadOf")(
        function* (threadId) {
          const shell = yield* threads.getThreadShell(threadId);
          return shell === null
            ? null
            : { projectId: shell.projectId, deleted: shell.deletedAt !== null };
        },
        Effect.mapError(runError("thread")),
      ),
    });
  }),
);
