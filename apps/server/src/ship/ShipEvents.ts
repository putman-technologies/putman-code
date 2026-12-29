import {
  type PersonId,
  type ShipDeploy,
  ShipDeploy as ShipDeploySchema,
  type ShipDeployInput,
  type ShipDeployResult,
  ShipError,
  type ShipEvent,
  type ShipEvents as ShipEventsList,
  type ShipMerge,
  ShipMerge as ShipMergeSchema,
  type ShipRecordMergeInput,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ShipEventsRepository from "../persistence/ShipEvents.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { ServerSettingsService } from "../serverSettings.ts";

/**
 * Merge and Deploy on chats (see `ship.ts` in contracts). Only the person who started a thread
 * and the owner merge or deploy from it; everyone who can see the thread sees the events.
 */
export class ShipEvents extends Context.Service<
  ShipEvents,
  {
    readonly events: Effect.Effect<ShipEventsList>;
    /** The whole list now, then again on every change. */
    readonly stream: Stream.Stream<ShipEventsList>;
    /** `actor` absent: the owner. */
    readonly recordMerge: (input: {
      readonly input: ShipRecordMergeInput;
      readonly actor: PersonId | undefined;
    }) => Effect.Effect<ShipEvent, ShipError>;
    /** Runs under the caller's own GitHub identity: a member's call carries their token. */
    readonly deploy: (input: {
      readonly input: ShipDeployInput;
      readonly actor: PersonId | undefined;
    }) => Effect.Effect<ShipDeployResult, ShipError>;
  }
>()("t3/ship/ShipEvents") {}

/**
 * The two GitHub calls behind Deploy. The server reads them from PullRequestService, so a
 * member's dispatch runs under their own token.
 */
export class ShipWorkflows extends Context.Service<
  ShipWorkflows,
  Pick<PullRequestService.PullRequestService["Service"], "deployButton" | "workflowRun">
>()("t3/ship/ShipEvents/ShipWorkflows") {}

const layerWorkflows = Layer.effect(
  ShipWorkflows,
  Effect.map(PullRequestService.PullRequestService, (service) =>
    ShipWorkflows.of({ deployButton: service.deployButton, workflowRun: service.workflowRun }),
  ),
);

interface ShipState {
  readonly revision: number;
  readonly events: ReadonlyArray<ShipEvent>;
}

type DeployEvent = Extract<ShipEvent, { kind: "deploy" }>;

/** How often a running deploy's workflow run is read, and for how long it is followed. */
const FOLLOW_INTERVAL = Duration.seconds(15);
const FOLLOW_FOR_MS = 3 * 60 * 60 * 1000;
/** Consecutive failed reads after which a run is no longer followed. */
const FOLLOW_MAX_FAILURES = 20;

const decodeMerge = Schema.decodeUnknownEffect(Schema.fromJsonString(ShipMergeSchema));
const decodeDeploy = Schema.decodeUnknownEffect(Schema.fromJsonString(ShipDeploySchema));

const toRecord = (event: ShipEvent): ShipEventsRepository.ShipEventRecord => ({
  eventId: event.eventId,
  threadId: event.threadId,
  projectId: event.projectId,
  kind: event.kind,
  actorPersonId: event.actorPersonId ?? null,
  payloadJson: JSON.stringify(event.kind === "merged" ? event.merge : event.deploy),
  createdAt: event.createdAt,
  updatedAt: event.updatedAt,
});

const fromRecord = Effect.fn("ShipEvents.fromRecord")(function* (
  record: ShipEventsRepository.ShipEventRecord,
) {
  const base = {
    eventId: record.eventId,
    threadId: record.threadId,
    projectId: record.projectId,
    ...(record.actorPersonId === null ? {} : { actorPersonId: record.actorPersonId }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
  if (record.kind === "merged") {
    const merge: ShipMerge = yield* decodeMerge(record.payloadJson);
    return { ...base, kind: "merged", merge } satisfies ShipEvent;
  }
  const deploy: ShipDeploy = yield* decodeDeploy(record.payloadJson);
  return { ...base, kind: "deploy", deploy } satisfies ShipEvent;
});

const isRunning = (deploy: ShipDeploy) =>
  deploy.status === "queued" || deploy.status === "in_progress";

/** GitHub's run status in the few states a chat shows. */
export const deployStatusOf = (status: string): ShipDeploy["status"] =>
  status === "completed" ? "completed" : status === "in_progress" ? "in_progress" : "queued";

const make = Effect.gen(function* () {
  const repository = yield* ShipEventsRepository.ShipEventsRepository;
  const pullRequests = yield* ShipWorkflows;
  const settings = yield* ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;

  const unavailable = () => new ShipError({ reason: "unavailable" });
  const records = yield* repository.listEvents.pipe(
    Effect.tapError((cause) => Effect.logWarning("Could not read merges and deploys", { cause })),
    Effect.orElseSucceed(() => []),
  );
  const loaded: Array<ShipEvent> = [];
  for (const record of records) {
    const event = yield* fromRecord(record).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Skipping an unreadable merge or deploy", {
          eventId: record.eventId,
          cause,
        }),
      ),
      Effect.option,
    );
    if (Option.isSome(event)) loaded.push(event.value);
  }
  const stateRef = yield* Ref.make<ShipState>({ revision: 0, events: loaded });
  const changes = yield* PubSub.unbounded<number>();
  const writeLock = yield* Semaphore.make(1);

  const events: ShipEvents["Service"]["events"] = Ref.get(stateRef);

  const stream: ShipEvents["Service"]["stream"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before the first read so a change between them is not lost.
      const subscription = yield* PubSub.subscribe(changes);
      const first = yield* events;
      return Stream.concat(
        Stream.make(first),
        Stream.fromSubscription(subscription).pipe(
          Stream.filter((revision) => revision > first.revision),
          Stream.mapEffect(() => events),
        ),
      );
    }),
  );

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  /** Saves the event (new, or replacing the one with its id) and tells every subscriber. */
  const save = (event: ShipEvent) =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        yield* repository.save(toRecord(event)).pipe(Effect.mapError(unavailable));
        const revision = yield* Ref.modify(stateRef, (state) => {
          const index = state.events.findIndex((current) => current.eventId === event.eventId);
          const nextEvents =
            index === -1
              ? [...state.events, event]
              : state.events.map((current, at) => (at === index ? event : current));
          const next = { revision: state.revision + 1, events: nextEvents };
          return [next.revision, next] as const;
        });
        yield* PubSub.publish(changes, revision);
        return event;
      }),
    );

  const currentDeploy = (eventId: string) =>
    Effect.map(Ref.get(stateRef), (state) => {
      const event = state.events.find((current) => current.eventId === eventId);
      return event?.kind === "deploy" ? event : undefined;
    });

  const updateDeploy = (event: DeployEvent, deploy: ShipDeploy) =>
    Effect.flatMap(now, (updatedAt) => save({ ...event, deploy, updatedAt }));

  /** Follows a deploy's workflow run until it completes, then stops. */
  const follow = Effect.fn("ShipEvents.follow")(
    function* (eventId: string, startedAtMs: number) {
      let failures = 0;
      while (true) {
        yield* Effect.sleep(FOLLOW_INTERVAL);
        const event = yield* currentDeploy(eventId);
        if (event === undefined || !isRunning(event.deploy)) return;
        const runId = event.deploy.runId;
        const elapsed = DateTime.toEpochMillis(yield* DateTime.now) - startedAtMs;
        if (runId === null || elapsed > FOLLOW_FOR_MS) {
          yield* updateDeploy(event, { ...event.deploy, status: "unknown" });
          return;
        }
        const run = yield* pullRequests
          .workflowRun({
            projectId: event.projectId,
            repository: event.deploy.repository,
            ...(event.deploy.host === undefined ? {} : { host: event.deploy.host }),
            runId,
          })
          .pipe(Effect.option);
        if (Option.isNone(run)) {
          failures += 1;
          if (failures >= FOLLOW_MAX_FAILURES) {
            yield* updateDeploy(event, { ...event.deploy, status: "unknown" });
            return;
          }
          continue;
        }
        failures = 0;
        const status = deployStatusOf(run.value.status);
        const completed = status === "completed";
        const next: ShipDeploy = {
          ...event.deploy,
          status,
          conclusion: completed ? (run.value.conclusion ?? "unknown") : null,
          runNumber: run.value.runNumber ?? event.deploy.runNumber,
          url: run.value.url || event.deploy.url,
          completedAt: completed ? yield* now : null,
        };
        if (
          next.status !== event.deploy.status ||
          next.conclusion !== event.deploy.conclusion ||
          next.runNumber !== event.deploy.runNumber ||
          next.url !== event.deploy.url
        ) {
          yield* updateDeploy(event, next);
        }
        if (completed) return;
      }
    },
    (effect, eventId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Stopped following a deploy", { eventId, cause }),
        ),
      ),
  );

  const startFollowing = (event: DeployEvent) =>
    follow(event.eventId, DateTime.toEpochMillis(DateTime.makeUnsafe(event.createdAt))).pipe(
      Effect.forkDetach,
    );

  // Deploys still running when the server stopped are followed again.
  for (const event of loaded) {
    if (event.kind === "deploy" && isRunning(event.deploy)) yield* startFollowing(event);
  }

  /** The thread, if `actor` may merge or deploy from it: its creator, or the owner. */
  const requireThread = (threadId: ShipRecordMergeInput["threadId"], actor: PersonId | undefined) =>
    repository.thread(threadId).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new ShipError({ reason: "unknown_thread" })),
          onSome: (thread) =>
            actor === undefined || thread.createdByPersonId === actor
              ? Effect.succeed(thread)
              : Effect.fail(new ShipError({ reason: "not_allowed" })),
        }),
      ),
    );

  const newEventId = random.uuidV4().pipe(Effect.mapError(unavailable));

  const recordMerge: ShipEvents["Service"]["recordMerge"] = Effect.fn("ShipEvents.recordMerge")(
    function* ({ input, actor }) {
      const thread = yield* requireThread(input.threadId, actor);
      const existing = (yield* events).events.find(
        (event) =>
          event.kind === "merged" &&
          event.threadId === input.threadId &&
          event.merge.url === input.merge.url,
      );
      if (existing !== undefined) return existing;
      const createdAt = yield* now;
      return yield* save({
        eventId: yield* newEventId,
        threadId: input.threadId,
        projectId: thread.projectId,
        ...(actor === undefined ? {} : { actorPersonId: actor }),
        createdAt,
        updatedAt: createdAt,
        kind: "merged",
        merge: input.merge,
      });
    },
  );

  const failed = (cause: { readonly message: string }) =>
    new ShipError({ reason: "failed", detail: cause.message });

  const deploy: ShipEvents["Service"]["deploy"] = Effect.fn("ShipEvents.deploy")(function* ({
    input,
    actor,
  }) {
    const threadId = input.threadId;
    if (threadId === undefined) {
      // The project's settings list workflows without a chat; only the owner sets them.
      if (actor !== undefined || input.request.kind !== "list") {
        return yield* new ShipError({ reason: "not_allowed" });
      }
    } else {
      const thread = yield* requireThread(threadId, actor);
      if (thread.projectId !== input.projectId) {
        return yield* new ShipError({ reason: "unknown_thread" });
      }
    }
    const route = {
      projectId: input.projectId,
      repository: input.repository,
      ...(input.host === undefined ? {} : { host: input.host }),
    };
    if (input.request.kind === "list") {
      const result = yield* pullRequests
        .deployButton({ ...route, request: { kind: "list" } })
        .pipe(Effect.mapError(failed));
      return result.kind === "list"
        ? { kind: "list", base: result.base, workflows: result.workflows }
        : yield* new ShipError({ reason: "unavailable" });
    }
    // Only the workflow the owner picked for this project runs from a chat.
    const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    const workflow = resolveProjectSettings(current, input.projectId).settings.deployWorkflow;
    if (workflow === null || workflow.id !== input.request.workflowId) {
      return yield* new ShipError({
        reason: "failed",
        detail:
          "That workflow is not this project's deploy workflow. Pick it in the project's settings.",
      });
    }
    const result = yield* pullRequests
      .deployButton({ ...route, request: input.request })
      .pipe(Effect.mapError(failed));
    if (result.kind !== "dispatched" || threadId === undefined) {
      return yield* new ShipError({ reason: "unavailable" });
    }
    const createdAt = yield* now;
    const runId = result.runId ?? null;
    const event = yield* save({
      eventId: yield* newEventId,
      threadId,
      projectId: input.projectId,
      ...(actor === undefined ? {} : { actorPersonId: actor }),
      createdAt,
      updatedAt: createdAt,
      kind: "deploy",
      deploy: {
        ...(input.host === undefined ? {} : { host: input.host }),
        repository: input.repository,
        workflowId: workflow.id,
        workflowName: workflow.name,
        workflowFile: workflow.file,
        ref: result.base,
        inputs: input.request.inputs,
        runId,
        runNumber: null,
        url: result.url,
        // Without a run id there is nothing to follow; the card links to the workflow instead.
        status: runId === null ? "unknown" : "queued",
        conclusion: null,
        completedAt: null,
      },
    });
    if (event.kind === "deploy" && runId !== null) yield* startFollowing(event);
    return { kind: "dispatched", event };
  });

  return ShipEvents.of({ events, stream, recordMerge, deploy });
});

/** Without the GitHub calls, for tests that bring their own. */
export const layerWithoutWorkflows = Layer.effect(ShipEvents, make).pipe(
  Layer.provide(ShipEventsRepository.layer),
);

export const layer = layerWithoutWorkflows.pipe(Layer.provide(layerWorkflows));
