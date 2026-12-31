import { linkOriginIsFenced, type OrchestrationV2AppThread } from "@t3tools/contracts";
import {
  historicalMessage,
  limitCommandOutput,
  renderHistory,
  selectHistory,
} from "@t3tools/provider-core/server/handoffBudget";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as NotesVault from "./NotesVault.ts";

const SUMMARY_HISTORY_BYTES = 24_000;

/** Writes a note to the notes vault for each of the owner's own chats they settle. */
export class NotesVaultSummaries extends Context.Service<
  NotesVaultSummaries,
  { readonly start: () => Effect.Effect<void, never, Scope.Scope> }
>()("t3/notesVault/NotesVaultSummaries") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const vault = yield* NotesVault.NotesVault;
  // Settling many chats at once writes their notes one by one. Not durable: a restart drops the rest.
  const settled = yield* Queue.unbounded<OrchestrationV2AppThread>();
  // Settling a settled chat again keeps its settledAt, so it is not written twice.
  const written = new Set<string>();

  const summarize = Effect.fn("NotesVaultSummaries.summarize")(
    function* (thread: OrchestrationV2AppThread) {
      if (thread.settledAt === null || !(yield* vault.enabled)) return;
      const settledAt = thread.settledAt;
      const key = `${thread.id}@${DateTime.formatIso(settledAt)}`;
      if (written.has(key)) return;
      const { visibleTurnItems } = yield* projections.getThreadProjection(thread.id);
      if (!visibleTurnItems.some(({ item }) => item.type === "assistant_message")) return;
      const project = yield* projects.get(thread.projectId);
      if (Option.isNone(project)) return;
      const selected = selectHistory({
        messages: visibleTurnItems.flatMap(
          ({ item }) => historicalMessage(limitCommandOutput(item)) ?? [],
        ),
        coverage: "Digest of the settled chat, oldest first.",
        budget: SUMMARY_HISTORY_BYTES,
      });
      const settings = resolveProjectSettings(
        yield* serverSettings.getSettings,
        thread.projectId,
      ).settings;
      const { summary } = yield* textGeneration.generateThreadSummary({
        cwd: project.value.workspaceRoot,
        title: thread.title,
        projectTitle: project.value.title,
        history: renderHistory(selected.messages, selected.context),
        modelSelection: settings.textGenerationModelSelection,
        projectId: thread.projectId,
      });
      yield* vault.saveChatSummary({
        threadId: thread.id,
        title: thread.title,
        project: project.value.title,
        settledAt,
        summary,
      });
      written.add(key);
    },
    (effect, thread) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("writing a settled chat's note failed", {
                threadId: thread.id,
                cause,
              }),
        ),
      ),
  );

  const start: NotesVaultSummaries["Service"]["start"] = Effect.fn("NotesVaultSummaries.start")(
    function* () {
      yield* forkParked(Effect.forever(Queue.take(settled).pipe(Effect.flatMap(summarize))));
      yield* forkParked(
        Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
          event.type === "thread.settled" &&
          event.payload.createdByPersonId === undefined &&
          (event.payload.linkOrigin === undefined ||
            !linkOriginIsFenced(event.payload.linkOrigin)) &&
          event.payload.lineage.relationshipToParent !== "subagent"
            ? Queue.offer(settled, event.payload)
            : Effect.void,
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("notes vault settle stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return NotesVaultSummaries.of({ start });
});

export const layer = Layer.effect(NotesVaultSummaries, make);
