import { createPlaybookAtoms } from "@t3tools/client-runtime/state/playbook";

import { connectionAtomRuntime } from "../connection/runtime";

/** Engineering Playbook reads and actions. Prompts stay on the server; nothing here is stored. */
export const playbook = createPlaybookAtoms(connectionAtomRuntime);
