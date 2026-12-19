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
import * as MacosComputer from "./macosComputer.ts";

/** This machine's screen, mouse and keyboard, for agents here and in linked environments. */
export class ComputerControl extends Context.Service<
  ComputerControl,
  {
    readonly screenshot: Effect.Effect<ComputerToolResult, ComputerToolError>;
    /** Runs `action`, lets the screen settle, and returns a new screenshot. */
    readonly act: (action: ComputerAction) => Effect.Effect<ComputerToolResult, ComputerToolError>;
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

  const capture = Effect.fn("ComputerControl.capture")(function* (state: DisplayState) {
    const size = MacosComputer.screenshotSize(state);
    const directory = yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "t3-computer-" })
      .pipe(
        Effect.mapError((cause) => failed("Could not make a folder for the screenshot.", cause)),
      );
    const full = path.join(directory, "screen.png");
    const small = path.join(directory, "screen.jpg");
    const shot = yield* run("/usr/sbin/screencapture", ["-x", "-m", "-t", "png", full]);
    if (shot.code !== 0) {
      if (!shot.stderr.includes("could not create image")) {
        return yield* failed(`screencapture failed: ${shot.stderr.trim()}`);
      }
      yield* jxa(MacosComputer.REQUEST_SCREEN_RECORDING_SCRIPT).pipe(Effect.ignore);
      return yield* new ComputerToolError({
        code: "screen_recording_denied",
        reason:
          "PutmanCode may not see the screen on this Mac yet. Ask the user to turn PutmanCode on in System Settings > Privacy & Security > Screen & System Audio Recording, then quit and reopen PutmanCode.",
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
      screenshot: {
        mimeType: "image/jpeg" as const,
        data: Buffer.from(bytes).toString("base64"),
        width: size.width,
        height: size.height,
      },
      ...(state.frontmostApp === null ? {} : { frontmostApp: state.frontmostApp }),
    };
  }, Effect.scoped);

  const screenshot = Effect.flatMap(ready(false), capture).pipe(
    Effect.withSpan("ComputerControl.screenshot"),
  );

  const act = Effect.fn("ComputerControl.act")(function* (action: ComputerAction) {
    const state = yield* ready(true);
    const planned = MacosComputer.planAction(action, state);
    if (Result.isFailure(planned)) {
      return yield* new ComputerToolError({ code: "invalid_action", reason: planned.failure });
    }
    yield* jxa(MacosComputer.actionScript(planned.success));
    yield* Effect.sleep(SETTLE);
    return yield* capture(yield* ready(false));
  });

  return ComputerControl.of({ screenshot, act });
});

export const layer = Layer.effect(ComputerControl, make);
