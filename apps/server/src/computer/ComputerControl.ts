import {
  type ComputerAction,
  ComputerToolError,
  type ComputerToolResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import * as MacosBackground from "./macosBackground.ts";
import * as MacosComputer from "./macosComputer.ts";

/** With `app`, background mode: only that app's front window, without the user's pointer. */
export interface ComputerTargetOptions {
  readonly app?: string | undefined;
}

/** This machine's screen, mouse and keyboard, for agents here and in linked environments. */
export class ComputerControl extends Context.Service<
  ComputerControl,
  {
    readonly screenshot: (
      target: ComputerTargetOptions,
    ) => Effect.Effect<ComputerToolResult, ComputerToolError>;
    /** Runs `action`, lets the screen settle, and returns a new screenshot. */
    readonly act: (
      action: ComputerAction,
      target: ComputerTargetOptions,
    ) => Effect.Effect<ComputerToolResult, ComputerToolError>;
  }
>()("t3/computer/ComputerControl") {}

const DisplayState = Schema.Struct({
  width: Schema.Finite,
  height: Schema.Finite,
  locked: Schema.Boolean,
  onConsole: Schema.Boolean,
  asleep: Schema.Boolean,
  accessibility: Schema.Boolean,
  frontmostApp: Schema.NullOr(Schema.String),
});
type DisplayState = typeof DisplayState.Type;
const decodeDisplayState = Schema.decodeUnknownEffect(Schema.fromJsonString(DisplayState));

const WindowListing = Schema.Struct({
  windows: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      pid: Schema.Int,
      app: Schema.String,
      title: Schema.String,
      x: Schema.Finite,
      y: Schema.Finite,
      width: Schema.Finite,
      height: Schema.Finite,
      onscreen: Schema.Boolean,
    }),
  ),
});
const decodeWindowListing = Schema.decodeUnknownEffect(Schema.fromJsonString(WindowListing));

const BackgroundReport = Schema.Struct({
  done: Schema.Array(Schema.String),
  typeFrom: Schema.optionalKey(Schema.Int),
});
const decodeBackgroundReport = Schema.decodeUnknownEffect(Schema.fromJsonString(BackgroundReport));

// Long enough for a background app to launch and draw its first window.
const OPEN_SETTLE = "1500 millis";

const isWebAddress = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

// Long enough for a click's menu or page change to draw before the next screenshot.
const SETTLE = "500 millis";
const JPEG_QUALITY = "70";

const failed = (reason: string, cause?: unknown) =>
  new ComputerToolError({ code: "failed", reason, cause });

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const run = (command: string, args: ReadonlyArray<string>, stdin?: string) =>
    runner
      .run({ command, args, timeout: "30 seconds", ...(stdin === undefined ? {} : { stdin }) })
      .pipe(Effect.mapError((cause) => failed(`${path.basename(command)} did not run.`, cause)));

  // The script goes on stdin: typed text can be a password, and argv is visible to `ps`.
  const jxa = Effect.fn("ComputerControl.jxa")(function* (script: string) {
    const output = yield* run("/usr/bin/osascript", ["-l", "JavaScript", "-"], script);
    if (output.code !== 0) {
      return yield* failed(
        `macOS refused the request: ${output.stderr.trim() || `osascript exited with code ${output.code}.`}`,
      );
    }
    return output.stdout.trim();
  });

  const readState = jxa(MacosComputer.STATE_SCRIPT).pipe(
    Effect.flatMap((text) =>
      decodeDisplayState(text).pipe(
        Effect.mapError((cause) =>
          failed("macOS answered with an unreadable screen state.", cause),
        ),
      ),
    ),
  );

  const ready = Effect.fn("ComputerControl.ready")(function* (needsInput: boolean) {
    const platform = yield* HostProcess.Platform;
    if (platform !== "darwin") {
      return yield* new ComputerToolError({
        code: "unsupported_platform",
        reason: `This machine runs ${platform}, and PutmanCode controls only a Mac's screen. To control the user's Mac from here, pass its environmentId from t3_environment_links.`,
      });
    }
    let state = yield* readState;
    if (state.asleep) {
      // Declares user activity for a second, which wakes the display.
      yield* run("/usr/bin/caffeinate", ["-u", "-t", "1"]);
      state = yield* readState;
    }
    if (state.locked || !state.onConsole) {
      return yield* new ComputerToolError({
        code: "screen_locked",
        reason:
          "The Mac's screen is locked, or another user is signed in. Ask the user to unlock it, then try again.",
      });
    }
    if (needsInput && !state.accessibility) {
      yield* jxa(MacosComputer.REQUEST_ACCESSIBILITY_SCRIPT).pipe(Effect.ignore);
      return yield* new ComputerToolError({
        code: "accessibility_denied",
        reason:
          "PutmanCode may not control the mouse and keyboard on this Mac yet. Ask the user to turn PutmanCode on in System Settings > Privacy & Security > Accessibility, then try again.",
      });
    }
    return state;
  });

  /** Captures with `screencapture` and shrinks the image to `size` as a JPEG. */
  const captureImage = Effect.fn("ComputerControl.captureImage")(function* (
    source: ReadonlyArray<string>,
    size: MacosComputer.DisplayPoints,
  ) {
    const directory = yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "t3-computer-" })
      .pipe(
        Effect.mapError((cause) => failed("Could not make a folder for the screenshot.", cause)),
      );
    const full = path.join(directory, "screen.png");
    const small = path.join(directory, "screen.jpg");
    const shot = yield* run("/usr/sbin/screencapture", ["-x", ...source, "-t", "png", full]);
    if (shot.code !== 0) {
      if (!shot.stderr.includes("could not create image")) {
        return yield* failed(`screencapture failed: ${shot.stderr.trim()}`);
      }
      yield* jxa(MacosComputer.REQUEST_SCREEN_RECORDING_SCRIPT).pipe(Effect.ignore);
      return yield* new ComputerToolError({
        code: "screen_recording_denied",
        reason:
          "PutmanCode may not see the screen on this Mac yet. Ask the user to turn PutmanCode on in System Settings > Privacy & Security > Screen & System Audio Recording, then quit and reopen PutmanCode. If it is already on, remove it with the minus button and add it again: a grant from an older PutmanCode no longer applies.",
      });
    }
    const resized = yield* run("/usr/bin/sips", [
      "-z",
      String(size.height),
      String(size.width),
      "-s",
      "format",
      "jpeg",
      "-s",
      "formatOptions",
      JPEG_QUALITY,
      full,
      "--out",
      small,
    ]);
    if (resized.code !== 0) {
      return yield* failed(`Could not shrink the screenshot: ${resized.stderr.trim()}`);
    }
    const bytes = yield* fileSystem
      .readFile(small)
      .pipe(Effect.mapError((cause) => failed("Could not read the screenshot.", cause)));
    return {
      mimeType: "image/jpeg" as const,
      data: Buffer.from(bytes).toString("base64"),
      width: size.width,
      height: size.height,
    };
  }, Effect.scoped);

  const capture = Effect.fn("ComputerControl.capture")(function* (state: DisplayState) {
    const screenshot = yield* captureImage(["-m"], MacosComputer.screenshotSize(state));
    return {
      screenshot,
      ...(state.frontmostApp === null ? {} : { frontmostApp: state.frontmostApp }),
    };
  });

  const listWindows = jxa(MacosBackground.WINDOWS_SCRIPT).pipe(
    Effect.flatMap((text) =>
      decodeWindowListing(text).pipe(
        Effect.mapError((cause) => failed("macOS answered with an unreadable window list.", cause)),
      ),
    ),
  );

  const findWindow = Effect.fn("ComputerControl.findWindow")(function* (app: string) {
    const listing = yield* listWindows;
    const window = MacosBackground.pickAppWindow(listing, app);
    if (Result.isFailure(window)) {
      return yield* new ComputerToolError({ code: "app_not_found", reason: window.failure });
    }
    return { listing, window: window.success };
  });

  /** One app's front window, captured by id so the windows covering it don't show. */
  const captureWindow = Effect.fn("ComputerControl.captureWindow")(function* (
    state: DisplayState,
    app: string,
  ) {
    const { listing, window } = yield* findWindow(app);
    const screenshot = yield* captureImage(
      ["-o", "-l", String(window.id)],
      MacosBackground.windowScreenshotSize(window),
    );
    return {
      screenshot,
      window: window.title === "" ? window.app : window.title,
      apps: [...MacosBackground.appsWithWindows(listing)],
      ...(state.frontmostApp === null ? {} : { frontmostApp: state.frontmostApp }),
    };
  });

  /** Opens an app or a web address; in background mode without bringing it forward. */
  const open = Effect.fn("ComputerControl.open")(function* (
    action: ComputerAction,
    app: string | undefined,
    background: boolean,
  ) {
    const url = action.url?.trim();
    if (url !== undefined && url !== "" && !isWebAddress(url)) {
      return yield* new ComputerToolError({
        code: "invalid_action",
        reason: "open takes an http or https address in url.",
      });
    }
    if ((url === undefined || url === "") && app === undefined) {
      return yield* new ComputerToolError({
        code: "invalid_action",
        reason: "open needs app, url, or both.",
      });
    }
    const opened = yield* run("/usr/bin/open", [
      ...(background ? ["-g"] : []),
      ...(app === undefined ? [] : ["-a", app]),
      ...(url === undefined || url === "" ? [] : [url]),
    ]);
    if (opened.code !== 0) {
      return yield* new ComputerToolError({
        code: app === undefined ? "failed" : "app_not_found",
        reason: `macOS could not open ${app ?? url}: ${opened.stderr.trim() || `open exited with code ${opened.code}.`}`,
      });
    }
    yield* Effect.sleep(OPEN_SETTLE);
  });

  const screenshot = Effect.fn("ComputerControl.screenshot")(function* (
    target: ComputerTargetOptions,
  ) {
    const state = yield* ready(false);
    return target.app === undefined
      ? yield* capture(state)
      : yield* captureWindow(state, target.app);
  });

  const act = Effect.fn("ComputerControl.act")(function* (
    action: ComputerAction,
    target: ComputerTargetOptions,
  ) {
    const app = target.app;
    if (action.action === "open") {
      yield* ready(false);
      yield* open(action, app, app !== undefined);
      const state = yield* ready(false);
      return app === undefined ? yield* capture(state) : yield* captureWindow(state, app);
    }
    const state = yield* ready(true);
    if (app === undefined) {
      const planned = MacosComputer.planAction(action, state);
      if (Result.isFailure(planned)) {
        return yield* new ComputerToolError({ code: "invalid_action", reason: planned.failure });
      }
      yield* jxa(MacosComputer.actionScript(planned.success));
      yield* Effect.sleep(SETTLE);
      return yield* capture(yield* ready(false));
    }
    const { window } = yield* findWindow(app);
    const steps = MacosBackground.planBackgroundAction(action, window);
    if (Result.isFailure(steps)) {
      return yield* new ComputerToolError({ code: "invalid_action", reason: steps.failure });
    }
    const report = yield* jxa(MacosBackground.backgroundScript(window.pid, steps.success)).pipe(
      Effect.flatMap((text) =>
        decodeBackgroundReport(text).pipe(
          Effect.mapError((cause) => failed("macOS answered with an unreadable report.", cause)),
        ),
      ),
    );
    if (report.typeFrom !== undefined) {
      const rest = MacosBackground.remainingTypeSteps(steps.success, report.typeFrom);
      yield* jxa(MacosComputer.typeScript(rest, window.pid));
    }
    yield* Effect.sleep(SETTLE);
    const result = yield* captureWindow(yield* ready(false), app);
    return report.done.includes(MacosBackground.SHORTCUT_AS_EVENTS)
      ? { ...result, note: MacosBackground.SHORTCUT_AS_EVENTS_NOTE }
      : result;
  });

  return ComputerControl.of({ screenshot, act });
});

export const layer = Layer.effect(ComputerControl, make);
