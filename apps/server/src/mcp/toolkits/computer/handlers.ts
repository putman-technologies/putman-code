import {
  type ComputerStep,
  ComputerToolError,
  type ComputerToolActInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CloudComputer from "../../../computer/cloud/CloudComputer.ts";
import * as ComputerControl from "../../../computer/ComputerControl.ts";
import type { ComputerAgent } from "../../../computer/ComputerSession.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import type { Caller } from "../../threadAccess.ts";
import { ComputerToolkit } from "./tools.ts";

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

// `environmentId` never reaches a handler here; `McpToolAccess` routes those calls away.
export const layer = McpToolAccess.toLayer(ComputerToolkit, {
  computer_screenshot: McpToolAccess.controlsComputer(
    ({ environmentId: _here, computer, app, display, zoom }, caller) =>
      Effect.gen(function* () {
        if (computer === "cloud") {
          if (app !== undefined) return yield* macOnly("app");
          if (display !== undefined) return yield* macOnly("display");
          if (zoom !== undefined) return yield* macOnly("zoom");
          return yield* (yield* CloudComputer.CloudComputer).screenshot;
        }
        return yield* (yield* ComputerControl.ComputerControl).screenshot(
          { app, display, zoom },
          agentOf(caller),
        );
      }),
  ),
  computer_act: McpToolAccess.controlsComputer((input, caller) =>
    Effect.gen(function* () {
      const steps = yield* stepsOf(input);
      if (input.computer === "cloud") {
        if (input.app !== undefined) return yield* macOnly("app");
        if (input.display !== undefined) return yield* macOnly("display");
        if (steps.some((step) => step.ref !== undefined)) {
          return yield* invalid(
            "The cloud computer has no element refs: use x and y from its screenshot.",
          );
        }
        return yield* (yield* CloudComputer.CloudComputer).act(steps);
      }
      return yield* (yield* ComputerControl.ComputerControl).act(
        { app: input.app, display: input.display, steps },
        agentOf(caller),
      );
    }),
  ),
});
