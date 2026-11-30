import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createAgentOrchestratorAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    directory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "ao:directory",
      tag: WS_METHODS.agentOrchestratorDirectory,
      staleTimeMs: 30_000,
      refreshIntervalMs: 60_000,
    }),
    latest: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "ao:chat",
      tag: WS_METHODS.agentOrchestratorChat,
      staleTimeMs: 0,
      refreshIntervalMs: 12_000,
    }),
    models: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "ao:models",
      tag: WS_METHODS.agentOrchestratorModels,
      staleTimeMs: 0,
    }),
    history: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "ao:chat-history",
      tag: WS_METHODS.agentOrchestratorChat,
      staleTimeMs: 60_000,
    }),
    act: createEnvironmentRpcCommand(runtime, {
      label: "ao:act",
      tag: WS_METHODS.agentOrchestratorAct,
    }),
  };
}
