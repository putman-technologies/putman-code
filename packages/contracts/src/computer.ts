import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";

/** Longest text one `type` action takes, in UTF-16 code units. */
export const COMPUTER_TYPE_TEXT_MAX_LENGTH = 10_000;

/** Most steps one `computer_act` call runs. */
const COMPUTER_STEPS_MAX = 20;

/** Longest one `wait` step sleeps. */
export const COMPUTER_WAIT_MAX_SECONDS = 10;

export const ComputerScreenshot = Schema.Struct({
  mimeType: Schema.Literal("image/jpeg"),
  data: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
});
export type ComputerScreenshot = typeof ComputerScreenshot.Type;

/** `mac` is the user's Mac; `cloud` is PutmanCode's cloud computer, a Linux desktop of its own. */
export const ComputerTarget = Schema.Literals(["mac", "cloud", "auto", "linux", "windows"]);
export type ComputerTarget = typeof ComputerTarget.Type;

const computerTarget = Schema.optional(
  ComputerTarget.annotate({
    description:
      "Omit for automatic selection. auto retries the Mac, then configured Linux and Windows desktops. Pin mac, linux or windows, or use cloud for InstaBox.",
  }),
);

const backgroundApp = Schema.optional(
  Schema.String.annotate({
    description:
      "Mac background mode: use only this app's front window, such as Safari, while the user keeps the screen. Pixels are the window's.",
  }),
);

const display = Schema.optional(
  Schema.Int.annotate({
    description:
      "Mac, without app: which display to show, numbered as `displays` lists them. Default 1, the main display.",
  }),
);

/** A part of the latest screenshot, in its pixels. */
export const ComputerRegion = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
});
export type ComputerRegion = typeof ComputerRegion.Type;

export const ComputerToolScreenshotInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  computer: computerTarget,
  app: backgroundApp,
  display,
  zoom: Schema.optional(
    ComputerRegion.annotate({
      description:
        "Mac: see this part of the latest screenshot (its pixels) at full detail, to read small text. Actions still take the full screenshot's pixels.",
    }),
  ),
});
export type ComputerToolScreenshotInput = typeof ComputerToolScreenshotInput.Type;

export const ComputerModifier = Schema.Literals(["cmd", "shift", "alt", "ctrl"]);
export type ComputerModifier = typeof ComputerModifier.Type;

export const ComputerActionKind = Schema.Literals([
  "click",
  "move",
  "drag",
  "scroll",
  "type",
  "key",
  "open",
  "wait",
]);
export type ComputerActionKind = typeof ComputerActionKind.Type;

/**
 * Everything one action takes besides its kind, flat as `preview_act` takes it, so every provider
 * can send it. Described once, on the call's own fields: steps take the same fields undescribed,
 * which keeps the tool list small.
 */
const actionFields = (described: boolean) => {
  const field = <S extends Schema.Top>(schema: S, description: string) =>
    Schema.optional(described ? schema.annotate({ description }) : schema);
  return {
    ref: field(
      Schema.String,
      "An element from the latest `elements`, such as e12. Prefer it to x and y.",
    ),
    x: field(Schema.Finite, "Pixel in the latest screenshot: click, move, drag start, scroll."),
    y: field(Schema.Finite, "Pixel in the latest screenshot: click, move, drag start, scroll."),
    toX: field(Schema.Finite, "drag: end pixel."),
    toY: field(Schema.Finite, "drag: end pixel."),
    button: field(Schema.Literals(["left", "right", "middle"]), "click. Default left."),
    clickCount: field(Schema.Int, "click: 2 double-clicks, 3 triple-clicks. Default 1."),
    modifiers: field(Schema.Array(ComputerModifier), "click or drag: keys held down."),
    text: field(Schema.String, "type: text to type. A newline presses Return."),
    replace: field(Schema.Boolean, "type with ref: replace the field's text."),
    keys: field(Schema.String, "key: one combo, such as cmd+shift+t, return, escape, tab, down."),
    deltaX: field(Schema.Finite, "scroll: lines. Positive scrolls right."),
    deltaY: field(Schema.Finite, "scroll: lines. Positive scrolls down."),
    url: field(
      Schema.String,
      "open: an http(s) address, in `app` if given. Without it, open starts `app`.",
    ),
    seconds: field(Schema.Finite, `wait: seconds, up to ${COMPUTER_WAIT_MAX_SECONDS}.`),
  };
};

/** One action of a `computer_act` call. */
export const ComputerStep = Schema.Struct({
  action: ComputerActionKind,
  ...actionFields(false),
});
export type ComputerStep = typeof ComputerStep.Type;

export const ComputerToolActInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  computer: computerTarget,
  app: backgroundApp,
  display,
  action: Schema.optional(ComputerActionKind),
  ...actionFields(true),
  steps: Schema.optional(
    Schema.Array(ComputerStep)
      .check(Schema.isMaxLength(COMPUTER_STEPS_MAX))
      .annotate({
        description: `Instead of action: up to ${COMPUTER_STEPS_MAX} actions, each with the fields above, done in order before one screenshot. Stops at the first that fails.`,
      }),
  ),
});
export type ComputerToolActInput = typeof ComputerToolActInput.Type;

/** One action, as the services run it. */
export type ComputerAction = ComputerStep;

export const ComputerToolResult = Schema.Struct({
  computer: Schema.optional(ComputerTarget),
  screenshot: ComputerScreenshot,
  frontmostApp: Schema.optional(Schema.String),
  /** The title of the window the screenshot shows, in background mode and on the cloud computer. */
  window: Schema.optional(Schema.String),
  /**
   * The window's controls and text, one per line: a ref for `ref`, the role, name, value and
   * state, and the center pixel in the screenshot.
   */
  elements: Schema.optional(Schema.String),
  /** A browser's page: its title and address. */
  page: Schema.optional(Schema.String),
  /** Mac background mode: apps with a window, by the names `app` takes. */
  apps: Schema.optional(Schema.Array(Schema.String)),
  /** Mac with more than one display: each one, numbered as `display` takes it. */
  displays: Schema.optional(Schema.Array(Schema.String)),
  /** What each step did, for a call with steps. */
  done: Schema.optional(Schema.Array(Schema.String)),
  /** The part of the full screenshot this zoomed screenshot shows, in the full screenshot's pixels. */
  zoom: Schema.optional(ComputerRegion),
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
  "element_not_found",
  "front_app_changed",
  "app_not_allowed",
  "busy",
  "stopped",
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

/** A point on the Mac's screen, in global display points. */
const ScreenPoint = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });

/**
 * Server to desktop app, on the computer channel: what an agent does on this Mac, so the app can
 * show it, and the apps it asks to use.
 */
export const DesktopComputerCommand = Schema.Union([
  /** An agent uses the computer: `app` in background mode, or the whole screen. */
  Schema.Struct({
    type: Schema.Literal("active"),
    /** Who acts, such as the chat's title. */
    agent: Schema.String,
    app: Schema.NullOr(Schema.String),
    /** Where the latest pointer action landed. */
    point: Schema.NullOr(ScreenPoint),
  }),
  Schema.Struct({ type: Schema.Literal("idle") }),
  /** Ask whether `agent` may use `app`; the desktop answers with `appAnswer`. */
  Schema.Struct({
    type: Schema.Literal("askApp"),
    requestId: TrimmedNonEmptyString,
    agent: Schema.String,
    app: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("cancelAsk"), requestId: TrimmedNonEmptyString }),
]);
export type DesktopComputerCommand = typeof DesktopComputerCommand.Type;

export const ComputerAppAnswer = Schema.Literals(["once", "always", "deny"]);
export type ComputerAppAnswer = typeof ComputerAppAnswer.Type;

/** Desktop app to server, on the computer channel. */
export const DesktopComputerEvent = Schema.Union([
  /** The user pressed Stop: end what agents do on the computer now. */
  Schema.Struct({ type: Schema.Literal("stop") }),
  Schema.Struct({
    type: Schema.Literal("appAnswer"),
    requestId: TrimmedNonEmptyString,
    answer: ComputerAppAnswer,
  }),
]);
export type DesktopComputerEvent = typeof DesktopComputerEvent.Type;
