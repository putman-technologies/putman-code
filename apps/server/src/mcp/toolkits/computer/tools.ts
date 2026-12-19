import {
  ComputerToolActInput,
  ComputerToolError,
  ComputerToolResult,
  ComputerToolScreenshotInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ComputerControl from "../../../computer/ComputerControl.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ComputerControl.ComputerControl,
];

const ComputerToolFailure = Schema.Union([ComputerToolError, OrchestratorMcpFailure]);

export const ComputerScreenshotTool = Tool.make("computer_screenshot", {
  description:
    "See the screen of the user's Mac. Its pixels are the coordinates `computer_act` takes. Running on another machine, such as a server: pass the Mac's `environmentId` from `t3_environment_links`.",
  parameters: ComputerToolScreenshotInput,
  success: ComputerToolResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Screenshot computer")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

export const ComputerActTool = Tool.make("computer_act", {
  description:
    "Click, move, drag, scroll, type or press keys on the user's Mac, then see the screen again. Take `computer_screenshot` first; x and y are pixels in the latest screenshot. Ask the user before you send, buy, delete or sign in to anything. Pass the same `environmentId` as the screenshot.",
  parameters: ComputerToolActInput,
  success: ComputerToolResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Control computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const ComputerToolkit = Toolkit.make(ComputerScreenshotTool, ComputerActTool);
