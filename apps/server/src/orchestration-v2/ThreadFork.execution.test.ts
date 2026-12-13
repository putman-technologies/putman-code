import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

// PutmanCode's bulk chat cleanup. Upstream moved its other fork cases to Story specs.
const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make(driver);
const modelSelection = { instanceId, model: "test-model" };
const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("No provider turn runs in these cases"),
};
const layer = ProviderReplayHarness.layerWithRegistry(
  { name: "bulk-delete-codex" },
  ProviderAdapterRegistry.layerFromAdapters([adapter]),
  { runEffectWorker: false },
);

const createParent = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: ProjectId.make("side-chat-project"),
      title: "Side chat parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

it.effect("bulk deletion checks settlement and project under the thread lock", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("settled-cleanup");
    const projectId = ProjectId.make("side-chat-project");
    yield* createParent(threadId);
    const remove = (id: string, settledInProject: ProjectId) =>
      orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make(id),
        threadId,
        settledInProject,
      });
    yield* remove("cleanup-active", projectId).pipe(Effect.flip);
    yield* orchestrator.dispatch({
      type: "thread.settle",
      threadId,
      commandId: CommandId.make("cleanup-settle"),
    });
    yield* remove("cleanup-wrong-project", ProjectId.make("other")).pipe(Effect.flip);
    assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.deletedAt);
    yield* remove("cleanup-settled", projectId);
    assert.isNotNull((yield* orchestrator.getThreadProjection(threadId)).thread.deletedAt);
  }).pipe(Effect.provide(layer)),
);
