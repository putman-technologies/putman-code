import { type ServerConfig, WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Merges and deploys on one environment's chats. */
export function createShipEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Every event the session may see, sent again after every change. */
    events: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:ship:events",
      tag: WS_METHODS.shipSubscribe,
    }),
    recordMerge: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:ship:record-merge",
      tag: WS_METHODS.shipRecordMerge,
    }),
    deploy: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:ship:deploy",
      tag: WS_METHODS.shipDeploy,
    }),
  };
}

/** Servers before 2.0.0-beta.4 have no Merge and Deploy on chats. */
export const offersShip = (config: Pick<ServerConfig, "environment"> | null | undefined) =>
  config?.environment.capabilities.ship === true;
