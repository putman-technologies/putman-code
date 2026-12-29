import { type ServerConfig, WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Help requests and notes on one environment's members' threads. */
export function createHelpEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Every entry the session may see, sent again after every change. */
    entries: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:help:entries",
      tag: WS_METHODS.helpSubscribe,
    }),
    post: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:help:post",
      tag: WS_METHODS.helpPost,
    }),
  };
}

/** Servers before 2.0.0-beta.2 have no help RPCs. */
export const offersHelp = (config: Pick<ServerConfig, "environment"> | null | undefined) =>
  config?.environment.capabilities.help === true;
