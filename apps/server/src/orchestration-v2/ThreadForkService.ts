import {
  ContextTransferId,
  DEFAULT_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  type ModelSelection,
  OrchestrationV2Actor,
  OrchestrationV2AppThread,
  OrchestrationV2ContextSourcePoint,
  OrchestrationV2ContextTransfer,
  OrchestrationV2CreationSource,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  PersonId,
  type ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  providerInstanceUsableBy,
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
  ThreadGroup,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export interface ThreadForkPlanV2 {
  readonly targetThread: OrchestrationV2AppThread;
  readonly transfer: OrchestrationV2ContextTransfer;
}

export class ThreadForkPlanError extends Schema.TaggedError<ThreadForkPlanError>()(
  "ThreadForkPlanError",
  {
    sourceThreadId: ThreadId,
    targetThreadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/** waiting means provider-finished with checkpoint capture pending. */
export function isForkableSourceRunStatus(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "completed" ||
    status === "waiting" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled"
  );
}

export function forkableSourceRunStatusError(
  run: Pick<OrchestrationV2Run, "id" | "status">,
): string {
  return `Fork source run ${run.id} is ${run.status}; in-progress and rolled-back runs cannot be forked.`;
}

/**
 * The model a fork runs on when its forker may not use its source's instance, which signs in as
 * someone else: the forker's instance of the source's driver, else their first enabled one.
 * `undefined` keeps the source's; `null` means the forker has no instance to continue on.
 */
export function forkModelSelectionFor(input: {
  readonly settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
  readonly projectId: ProjectId;
  /** Who forks; absent for the owner. */
  readonly personId: PersonId | undefined;
  readonly source: ModelSelection;
}): ModelSelection | null | undefined {
  const { settings, projectId, personId, source } = input;
  const instances = settings.providerInstances;
  if (providerInstanceUsableBy(instances, personId, source.instanceId)) return undefined;
  const driverOf = (instanceId: ProviderInstanceId) =>
    (Object.hasOwn(instances, instanceId) ? instances[instanceId]?.driver : undefined) ??
    ProviderDriverKind.make(instanceId);
  const sourceDriver = driverOf(source.instanceId);
  // Built-in drivers' default instances run unconfigured, and only ever as the owner.
  const defaults =
    personId === undefined
      ? [sourceDriver, ...Object.keys(DEFAULT_MODEL_BY_PROVIDER)].map((driver) =>
          defaultInstanceIdForDriver(ProviderDriverKind.make(driver)),
        )
      : [];
  const usable = [
    ...new Set([...defaults, ...Object.keys(instances).map((id) => ProviderInstanceId.make(id))]),
  ].filter(
    (instanceId) =>
      providerInstanceUsableBy(instances, personId, instanceId) &&
      resolveProjectProviderInstanceEnabled(settings, projectId, instanceId),
  );
  const sameDriver = usable.find((instanceId) => driverOf(instanceId) === sourceDriver);
  if (sameDriver !== undefined) return { ...source, instanceId: sameDriver };
  for (const instanceId of usable) {
    const model = DEFAULT_MODEL_BY_PROVIDER[driverOf(instanceId)];
    if (model !== undefined) return { instanceId, model };
  }
  return null;
}

export interface ThreadForkServiceV2Shape {
  readonly plan: (input: {
    readonly sourceProjection: Pick<OrchestrationV2ThreadProjection, "thread">;
    /** Null only for a side chat whose parent has no stable run yet. */
    readonly sourceRun: OrchestrationV2Run | null;
    readonly sourceProviderThread: OrchestrationV2ProviderThread | undefined;
    readonly sourceTokenUsage?: OrchestrationV2ProviderTurnTokenUsage | undefined;
    readonly canonicalSourcePoint: OrchestrationV2ContextSourcePoint;
    readonly transferId: ContextTransferId;
    readonly targetThreadId: ThreadId;
    readonly title?: string;
    readonly sideChat?: boolean;
    /** The group the fork joins: its source's, or one made for both. Not for a side chat. */
    readonly group?: ThreadGroup;
    readonly createdBy: OrchestrationV2Actor;
    readonly creationSource: OrchestrationV2CreationSource;
    /** Who forks; absent means the owner, whoever started the source. */
    readonly createdByPersonId?: PersonId;
    /** From `forkModelSelectionFor`, when the forker may not use the source's instance. */
    readonly modelSelection?: ModelSelection;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<ThreadForkPlanV2, ThreadForkPlanError>;
}

export class ThreadForkServiceV2 extends Context.Service<
  ThreadForkServiceV2,
  ThreadForkServiceV2Shape
>()("t3/orchestration-v2/ThreadForkService/ThreadForkServiceV2") {}

export const layer: Layer.Layer<ThreadForkServiceV2> = Layer.succeed(
  ThreadForkServiceV2,
  ThreadForkServiceV2.of({
    plan: Effect.fn("ThreadForkService.plan")(function* (input) {
      const { sourceRun } = input;
      const sourceLineage = input.sourceProjection.thread.lineage;
      // A task a linked environment delegated here is a subagent of a remote thread.
      if (
        input.sideChat &&
        (sourceLineage.sideChat ||
          sourceLineage.relationshipToParent === "subagent" ||
          input.sourceProjection.thread.delegatedFrom !== undefined)
      ) {
        return yield* new ThreadForkPlanError({
          sourceThreadId: input.sourceProjection.thread.id,
          targetThreadId: input.targetThreadId,
          cause: sourceLineage.sideChat
            ? "A side chat cannot start another side chat."
            : "A subagent cannot start a side chat.",
        });
      }
      if (sourceRun !== null && !isForkableSourceRunStatus(sourceRun.status)) {
        return yield* new ThreadForkPlanError({
          sourceThreadId: input.sourceProjection.thread.id,
          targetThreadId: input.targetThreadId,
          cause: forkableSourceRunStatusError(sourceRun),
        });
      }
      // The remote parent delegated the source thread, not its forks.
      // Nor is a fork a step of the run its source was one of, or part of its move.
      const {
        delegatedFrom: _delegatedFrom,
        workflowRun: _workflowRun,
        handoff: _handoff,
        // A side chat or a hidden fork joins no group, and no fork does while Thread groups is off.
        group: _group,
        createdByPersonId: _createdByPersonId,
        ...inherited
      } = input.sourceProjection.thread;
      const targetThread: OrchestrationV2AppThread = {
        ...inherited,
        ...(input.createdByPersonId === undefined
          ? {}
          : { createdByPersonId: input.createdByPersonId }),
        // A fresh session on the forker's instance carries the conversation over as context.
        ...(input.modelSelection === undefined
          ? {}
          : {
              modelSelection: input.modelSelection,
              providerInstanceId: input.modelSelection.instanceId,
            }),
        ...(input.group === undefined ? {} : { group: input.group }),
        // PR context follows the conversation; watching remains the source thread's responsibility.
        pullRequests: input.sourceProjection.thread.pullRequests?.map(
          ({ watch: _watch, ...link }) => link,
        ),
        createdBy: input.createdBy,
        creationSource: input.creationSource,
        id: input.targetThreadId,
        title: input.title ?? `${input.sourceProjection.thread.title} fork`,
        // The source's title job and rename stay with the source thread.
        titleRegeneration: null,
        titleRenamed: false,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: input.sourceProjection.thread.id,
          relationshipToParent: "fork",
          rootThreadId: input.sourceProjection.thread.lineage.rootThreadId,
          ...(input.sideChat ? { sideChat: true } : {}),
        },
        forkedFrom:
          sourceRun === null
            ? null
            : { type: "run", threadId: input.sourceProjection.thread.id, runId: sourceRun.id },
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastSnoozeWakeAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        activeOrderAt: null,
        autoSettleDisabledAt: null,
        // A guest link belongs to the thread it was made for.
        guestShare: null,
        lastVisitedAt: null,
        // A fork is a new thread; it does not inherit how often the source was opened.
        opens: null,
        deletedAt: null,
      };
      const transfer: OrchestrationV2ContextTransfer = {
        id: input.transferId,
        type: "fork",
        sourceThreadId: input.sourceProjection.thread.id,
        targetThreadId: input.targetThreadId,
        sourcePoint: input.canonicalSourcePoint,
        basePoint: null,
        sourceProviderInstanceId:
          sourceRun?.providerInstanceId ?? input.sourceProjection.thread.providerInstanceId,
        // Only native forks retain this context; portable handoffs rebuild it.
        sourceTokenUsage:
          input.modelSelection === undefined &&
          (sourceRun?.status === "completed" || sourceRun?.status === "waiting") &&
          input.sourceProviderThread?.nativeThreadRef?.strength === "strong"
            ? input.sourceTokenUsage
            : undefined,
        targetProviderInstanceId: null,
        targetRunId: null,
        status: "pending",
        resolution: null,
        createdBy: input.createdBy,
        error:
          input.sourceProviderThread?.nativeThreadRef?.strength === "strong"
            ? null
            : "Source provider thread does not expose a strong native thread ref.",
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
        consumedAt: null,
      };
      return { targetThread, transfer };
    }),
  }),
);
