import { createSecondBrainAtoms } from "@t3tools/client-runtime/state/second-brain";

import { connectionAtomRuntime } from "../connection/runtime";

export const secondBrain = createSecondBrainAtoms(connectionAtomRuntime);
