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

/** `mac` is the user's Mac; `cloud` is PutmanCode's cloud computer, a Linux desktop of its own. */
export const ComputerTarget = Schema.Literals(["mac", "cloud"]);
export type ComputerTarget = typeof ComputerTarget.Type;

const computerTarget = Schema.optional(
  ComputerTarget.annotate({
    description:
      "mac (default), or cloud: a Linux desktop with a browser, for web work that needn't use the Mac.",
  }),
);

const backgroundApp = Schema.optional(
  Schema.String.annotate({
    description:
      "Mac background mode: use only this app's front window, such as Safari, while the user keeps the screen. Pixels are the window's.",
  }),
);

export const ComputerToolScreenshotInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  computer: computerTarget,
  app: backgroundApp,
});
export type ComputerToolScreenshotInput = typeof ComputerToolScreenshotInput.Type;

const point = (description: string) => Schema.optional(Schema.Finite.annotate({ description }));

export const ComputerModifier = Schema.Literals(["cmd", "shift", "alt", "ctrl"]);
export type ComputerModifier = typeof ComputerModifier.Type;

/** One flat shape for every action, as `preview_act` takes, so every provider can send it. */
export const ComputerToolActInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  computer: computerTarget,
  app: backgroundApp,
  action: Schema.Literals(["click", "move", "drag", "scroll", "type", "key", "open"]),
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
  url: Schema.optional(
    Schema.String.annotate({
      description: "open: an http(s) address, in `app` if given. Without it, open starts `app`.",
    }),
  ),
});
export type ComputerToolActInput = typeof ComputerToolActInput.Type;
export type ComputerAction = Omit<ComputerToolActInput, "environmentId" | "computer" | "app">;

export const ComputerToolResult = Schema.Struct({
  screenshot: ComputerScreenshot,
  frontmostApp: Schema.optional(Schema.String),
  /** The title of the window the screenshot shows, in background mode and on the cloud computer. */
  window: Schema.optional(Schema.String),
  /** Mac background mode: apps with a window, by the names `app` takes. */
  apps: Schema.optional(Schema.Array(Schema.String)),
  /** Cloud computer: a view-only link where the user can watch it live. */
  watchUrl: Schema.optional(Schema.String),
  /** Something the action may not have done, such as a shortcut a background app ignores. */
  note: Schema.optional(Schema.String),
});
export type ComputerToolResult = typeof ComputerToolResult.Type;

export const ComputerToolErrorCode = Schema.Literals([
  "unsupported_platform",
  "screen_locked",
  "screen_recording_denied",
  "accessibility_denied",
  "invalid_action",
  "app_not_found",
  "not_configured",
  "unavailable",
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
