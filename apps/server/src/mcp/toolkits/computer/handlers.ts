import {
  type ComputerStep,
  type ComputerToolScreenshotInput,
  ComputerToolError,
  type ComputerToolActInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as CloudComputer from "../../../computer/cloud/CloudComputer.ts";
import * as ComputerControl from "../../../computer/ComputerControl.ts";
import type { ComputerAgent } from "../../../computer/ComputerSession.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import type { Caller } from "../../threadAccess.ts";
import { ComputerActTool, ComputerScreenshotTool, ComputerToolkit } from "./tools.ts";

const invalid = (reason: string) => new ComputerToolError({ code: "invalid_action", reason });

const macOnly = (what: string) =>
  invalid(
    `${what} is for the Mac. The cloud computer has one desktop at full detail: leave it out, or use computer: mac.`,
  );

/** The agent at work, as the user knows it: its chat here or on a linked machine, or the client. */
export const agentOf = (caller: Caller): ComputerAgent => {
  const thread = caller.caller;
  if (thread !== undefined) {
    return {
      key: `thread:${thread.id}`,
      label: thread.title.trim() === "" ? "A chat" : thread.title,
      thread: { threadId: thread.id, projectId: thread.projectId },
    };
  }
  const client = caller.scope.client;
  const sender = client?.senderThread;
  if (sender !== undefined) {
    return {
      key: `linked:${sender.environmentId}:${sender.threadId}`,
      label:
        sender.title.trim() === ""
          ? `A chat on ${client?.label ?? "another machine"}`
          : sender.title,
    };
  }
  if (client !== undefined) return { key: `client:${client.sessionId}`, label: client.label };
  return { key: "local", label: "An agent" };
};

/** One action, or the call's steps. */
export const stepsOf = (
  input: ComputerToolActInput,
): Effect.Effect<ReadonlyArray<ComputerStep>, ComputerToolError> => {
  const {
    environmentId: _here,
    computer: _computer,
    app: _app,
    display: _display,
    steps,
    ...action
  } = input;
  if (steps !== undefined && steps.length > 0) {
    return action.action === undefined
      ? Effect.succeed(steps)
      : Effect.fail(invalid("Give action or steps, not both."));
  }
  const kind = action.action;
  if (kind === undefined) return Effect.fail(invalid("Give action, or steps."));
  return Effect.succeed([{ ...action, action: kind }]);
};

// Macs from before automatic selection know only mac and cloud.
const refusesAuto = (failure: { readonly message: string }) =>
  failure.message.startsWith(`Invalid parameters for tool '${ComputerScreenshotTool.name}'`);

const route = Effect.fn("ComputerToolkit.route")(function* (
  input: ComputerToolScreenshotInput | ComputerToolActInput,
  caller: Caller,
  steps: readonly ComputerStep[],
) {
  const { computer, app, display } = input;
  const zoom = "zoom" in input ? input.zoom : undefined;
  const agent = agentOf(caller);
  const control = yield* ComputerControl.ComputerControl;
  const pool = control.pool;
  if (computer === "cloud" || computer === "linux" || computer === "windows") {
    if (app !== undefined) return yield* macOnly("app");
    if (display !== undefined) return yield* macOnly("display");
    if (zoom !== undefined) return yield* macOnly("zoom");
    if (computer === "cloud") {
      if (steps.some((step) => step.ref !== undefined))
        return yield* invalid(
          "The cloud computer has no element refs: use x and y from its screenshot.",
        );
      const cloud = yield* CloudComputer.CloudComputer;
      if (!steps.length) pool?.release(agent.key);
      return yield* steps.length ? cloud.act(steps) : cloud.screenshot;
    }
    if (!pool) return yield* invalid("This host has no self-hosted desktops configured.");
  }
  const automatic =
    (computer === undefined || computer === "auto") &&
    app === undefined &&
    display === undefined &&
    zoom === undefined;
  const local = steps.length
    ? control.act({ app, display, steps }, agent)
    : control.screenshot(
        {
          app,
          display,
          zoom,
          // A linked caller that names no computer asked for this Mac; its own pool sends auto.
          automatic:
            automatic &&
            (caller.scope.client?.linked === true ? computer === "auto" : pool !== undefined),
        },
        agent,
      );
  if (!pool) return yield* local;
  if (computer === "linux" || computer === "windows") {
    return yield* pool.run(agent.key, computer, steps, local);
  }
  // A link may select a VM here but cannot follow our own link to another Mac.
  if (caller.scope.client?.linked) return yield* local;
  const id = pool.macId;
  const mac = Effect.gen(function* () {
    if (!id || id === caller.scope.environmentId) return yield* local;
    const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    if (Option.isNone(forwarding) || caller.scope.linkedEnvironments === false)
      return yield* invalid("Linked Mac access is unavailable.");
    if (steps.length) {
      return yield* forwarding.value.call(caller.scope, ComputerActTool, id, {
        computer: "mac",
        app,
        display,
        steps,
      });
    }
    const look = (target: "auto" | "mac" | undefined) =>
      forwarding.value.call(caller.scope, ComputerScreenshotTool, id, {
        computer: target,
        app,
        display,
        zoom,
      });
    return yield* automatic
      ? look("auto").pipe(Effect.catchIf(refusesAuto, () => look(undefined)))
      : look("mac");
  });
  const macOnlyRequest = app !== undefined || display !== undefined || zoom !== undefined;
  return yield* pool.run(agent.key, macOnlyRequest ? "mac" : computer, steps, mac);
});

export const layer = McpToolAccess.toLayer(ComputerToolkit, {
  computer_screenshot: McpToolAccess.controlsComputer((input, caller) => route(input, caller, [])),
  computer_act: McpToolAccess.controlsComputer((input, caller) =>
    Effect.flatMap(stepsOf(input), (steps) => route(input, caller, steps)),
  ),
});
