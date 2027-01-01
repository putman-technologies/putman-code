import {
  ComputerToolActInput,
  ComputerToolError,
  ComputerToolResult,
  ComputerToolScreenshotInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as CloudComputer from "../../../computer/cloud/CloudComputer.ts";
import * as ComputerControl from "../../../computer/ComputerControl.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ComputerControl.ComputerControl,
  CloudComputer.CloudComputer,
];

const ComputerToolFailure = Schema.Union([ComputerToolError, OrchestratorMcpFailure]);

export const ComputerScreenshotTool = Tool.make("computer_screenshot", {
  description:
    "See the user's Mac, or one app's window with `app` (prefer it: the user keeps working), or the cloud computer. On the Mac it also returns `elements`: the window's controls and text, each with a ref (e12), role, name, state and center pixel (@x,y), and in a browser the page's links, buttons and fields. `zoom` shows part of the screenshot at full detail. For portable work omit environmentId and computer: configured hosts prefer the Mac and fall back to Linux or Windows when busy or offline. Follow the returned computer. For a specific linked Mac pass its environmentId. cloud uses InstaBox.",
  parameters: ComputerToolScreenshotInput,
  success: ComputerToolResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Screenshot computer")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromMembers);

export const ComputerActTool = Tool.make("computer_act", {
  description:
    "Act on the computer, then see it again. Take `computer_screenshot` first. Aim by `ref` from your latest elements: click presses it, type fills it (`replace: true` swaps its text; typing an option's text into a popup picks it), scroll brings it into view. Use x and y pixels only for what has no ref. Do several actions in one call with `steps`, such as filling a form and clicking Continue. Pass the same `environmentId`, `computer` and `app`. Ask the user before you send, buy, delete or sign in to anything.",
  parameters: ComputerToolActInput,
  success: ComputerToolResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Control computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromMembers);

export const ComputerToolkit = Toolkit.make(ComputerScreenshotTool, ComputerActTool);
