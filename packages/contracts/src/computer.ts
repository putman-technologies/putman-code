import * as Schema from "effect/Schema";

import { OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";

/** Longest text one `type` action takes, in UTF-16 code units. */
export const COMPUTER_TYPE_TEXT_MAX_LENGTH = 10_000;

export const ComputerScreenshot = Schema.Struct({
  mimeType: Schema.Literal("image/jpeg"),
  data: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
});
export type ComputerScreenshot = typeof ComputerScreenshot.Type;

export const ComputerToolScreenshotInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
});
export type ComputerToolScreenshotInput = typeof ComputerToolScreenshotInput.Type;

const point = (description: string) => Schema.optional(Schema.Finite.annotate({ description }));

export const ComputerModifier = Schema.Literals(["cmd", "shift", "alt", "ctrl"]);
export type ComputerModifier = typeof ComputerModifier.Type;

/** One flat shape for every action, as `preview_act` takes, so every provider can send it. */
export const ComputerToolActInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  action: Schema.Literals(["click", "move", "drag", "scroll", "type", "key"]),
  x: point("Pixel in the latest screenshot. click, move, drag start; scroll position."),
  y: point("Pixel in the latest screenshot. click, move, drag start; scroll position."),
  toX: point("drag: end pixel."),
  toY: point("drag: end pixel."),
  button: Schema.optional(
    Schema.Literals(["left", "right", "middle"]).annotate({ description: "click. Default left." }),
  ),
  clickCount: Schema.optional(
    Schema.Int.annotate({ description: "click: 2 double-clicks, 3 triple-clicks. Default 1." }),
  ),
  modifiers: Schema.optional(
    Schema.Array(ComputerModifier).annotate({ description: "click or drag: keys held down." }),
  ),
  text: Schema.optional(
    Schema.String.annotate({ description: "type: text to type. A newline presses Return." }),
  ),
  keys: Schema.optional(
    Schema.String.annotate({
      description: "key: one combo, such as cmd+shift+t, return, escape, tab, down, f5.",
    }),
  ),
  deltaX: point("scroll: lines. Positive scrolls right."),
  deltaY: point("scroll: lines. Positive scrolls down."),
});
export type ComputerToolActInput = typeof ComputerToolActInput.Type;
export type ComputerAction = Omit<ComputerToolActInput, "environmentId">;

export const ComputerToolResult = Schema.Struct({
  screenshot: ComputerScreenshot,
  frontmostApp: Schema.optional(Schema.String),
});
export type ComputerToolResult = typeof ComputerToolResult.Type;

export const ComputerToolErrorCode = Schema.Literals([
  "unsupported_platform",
  "screen_locked",
  "screen_recording_denied",
  "accessibility_denied",
  "invalid_action",
  "failed",
]);
export type ComputerToolErrorCode = typeof ComputerToolErrorCode.Type;

export class ComputerToolError extends Schema.TaggedError<ComputerToolError>()(
  "ComputerToolError",
  {
    code: ComputerToolErrorCode,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}
