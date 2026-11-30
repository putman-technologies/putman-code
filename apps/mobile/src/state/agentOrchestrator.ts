import { createAgentOrchestratorAtoms } from "@t3tools/client-runtime/state/agentOrchestrator";
import { connectionAtomRuntime } from "../connection/runtime";
export const ao = createAgentOrchestratorAtoms(connectionAtomRuntime);
