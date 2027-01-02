import {
  type ComputerAction,
  type ComputerRegion,
  COMPUTER_WAIT_MAX_SECONDS,
  ComputerToolError,
  type ComputerToolResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import type { ComputerAgent } from "./ComputerSession.ts";
import * as ComputerSession from "./ComputerSession.ts";
import * as DesktopPool from "./DesktopPool.ts";
import * as MacosBackground from "./macosBackground.ts";
import * as MacosBrowser from "./macosBrowser.ts";
import * as MacosComputer from "./macosComputer.ts";
import * as MacosElements from "./macosElements.ts";

/** Background mode with `app`: only that app's front window, without the user's pointer. */
export interface ComputerTargetOptions {
  readonly app?: string | undefined;
  /** Without `app`: which display, from 1, the main one. */
  readonly display?: number | undefined;
}

export interface ComputerScreenshotRequest extends ComputerTargetOptions {
  readonly zoom?: ComputerRegion | undefined;
  readonly automatic?: boolean;
}

export interface ComputerActRequest extends ComputerTargetOptions {
  readonly steps: ReadonlyArray<ComputerAction>;
}

/** This machine's screen, mouse and keyboard, for agents here and in linked environments. */
export class ComputerControl extends Context.Service<
  ComputerControl,
  {
    readonly pool?: Effect.Success<typeof DesktopPool.make>;
    readonly screenshot: (
      request: ComputerScreenshotRequest,
      agent: ComputerAgent,
    ) => Effect.Effect<ComputerToolResult, ComputerToolError>;
    /** Runs the steps in order, lets the screen settle, and returns a new screenshot. */
    readonly act: (
      request: ComputerActRequest,
      agent: ComputerAgent,
    ) => Effect.Effect<ComputerToolResult, ComputerToolError>;
  }
>()("t3/computer/ComputerControl") {}

const DisplayState = Schema.Struct({
  width: Schema.Finite,
  height: Schema.Finite,
  displays: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      x: Schema.Finite,
      y: Schema.Finite,
      width: Schema.Finite,
      height: Schema.Finite,
    }),
  ),
  locked: Schema.Boolean,
  userActive: Schema.Boolean,
  onConsole: Schema.Boolean,
  asleep: Schema.Boolean,
  accessibility: Schema.Boolean,
  frontmostApp: Schema.NullOr(Schema.String),
  frontmostPid: Schema.NullOr(Schema.Int),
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
// Before the first look after typing and other actions that rarely load anything.
const QUICK_SETTLE = "150 millis";
// Between looks while waiting for the screen to stop changing after a click or Return.
const SETTLE_POLL = "150 millis";
const SETTLE_MAX_MS = 2_500;
const OPEN_SETTLE_MAX_MS = 4_000;
// Between the steps of one call, so each lands on the screen the step before it left.
const STEP_GAP = "120 millis";
const JPEG_QUALITY = "70";
// What agents last saw, kept for this many agent and window pairs.
const SEEN_MAX = 64;
// A browser that won't run page scripts is named once in this long, not on every screenshot.
const BROWSER_NOTE_EVERY_MS = 10 * 60_000;

const isWebAddress = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

const failed = (reason: string, cause?: unknown) =>
  new ComputerToolError({ code: "failed", reason, cause });

const invalid = (reason: string) => new ComputerToolError({ code: "invalid_action", reason });

const quoted = (text: string) => JSON.stringify(text);

const fold = (app: string) =>
  app
    .trim()
    .toLowerCase()
    .replace(/\.app$/, "");

/** What one screenshot shows: a display or one window, and the screenshot's size. */
type View =
  | {
      readonly kind: "screen";
      readonly frontmostPid: number | null;
      readonly index: number;
      readonly frame: MacosComputer.DisplayFrame;
      readonly size: MacosComputer.DisplayPoints;
    }
  | {
      readonly kind: "window";
      readonly window: MacosBackground.AppWindow;
      readonly size: MacosComputer.DisplayPoints;
    };

const viewFrame = (view: View): MacosElements.Frame =>
  view.kind === "screen"
    ? view.frame
    : { x: view.window.x, y: view.window.y, width: view.window.width, height: view.window.height };

/** A global point as a pixel in the view's screenshot, or null outside it. */
const toPixel =
  (view: View): MacosElements.ToPixel =>
  (x, y) => {
    const frame = viewFrame(view);
    const px = ((x - frame.x) * view.size.width) / frame.width;
    const py = ((y - frame.y) * view.size.height) / frame.height;
    return px < 0 || py < 0 || px > view.size.width || py > view.size.height
      ? null
      : { x: px, y: py };
  };

/** A pixel in the view's screenshot as a global point. */
const fromPixel = (view: View, x: number, y: number) => {
  const frame = viewFrame(view);
  return {
    x: frame.x + (x * frame.width) / view.size.width,
    y: frame.y + (y * frame.height) / view.size.height,
  };
};

type Locator = MacosElements.AxLocator | MacosBrowser.DomLocator;

/** What the agent last saw of one target: refs to act on and the browser page, if any. */
interface Seen {
  readonly view: View;
  readonly refs: ReadonlyMap<string, Locator>;
  readonly browser: {
    readonly app: string;
    readonly kind: MacosBrowser.BrowserKind;
    readonly page: MacosBrowser.PageSnapshot;
    readonly viewport: MacosBrowser.Viewport | null;
  } | null;
}

/** One step's outcome: what it did and where the pointer went, for the badge. */
interface StepOutcome {
  readonly done: string;
  readonly point: { readonly x: number; readonly y: number } | null;
  readonly notes: ReadonlyArray<string>;
}

const outcome = (
  done: string,
  point: { readonly x: number; readonly y: number } | null = null,
  notes: ReadonlyArray<string> = [],
): StepOutcome => ({ done, point, notes });

const centerOf = (frame: MacosElements.Frame | null) =>
  frame === null ? null : { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };

/** Clicks, Return and opening apps can load something; the screen is watched until it stops changing. */
const mayLoad = (step: ComputerAction) =>
  step.action === "click" ||
  step.action === "drag" ||
  step.action === "open" ||
  (step.action === "key" && /(^|\+)(return|enter)$/i.test(step.keys?.trim() ?? "")) ||
  (step.action === "type" && (step.text ?? "").includes("\n"));

/** Reads a PNG's pixel size from its IHDR chunk. */
const pngSize = (bytes: Uint8Array) => {
  if (bytes.length < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

/** Errors one step of several can stop at, keeping the steps before it; others end the call. */
const STEP_ERRORS: ReadonlySet<string> = new Set([
  "invalid_action",
  "element_not_found",
  "app_not_found",
  "front_app_changed",
  "failed",
]);

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const session = yield* ComputerSession.ComputerSession;
  const seen = new Map<string, Seen>();
  const browserNotes = new Map<string, number>();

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
        reason: `This machine runs ${platform}, and Stoke controls only a Mac's screen. To control the user's Mac from here, pass its environmentId from t3_environment_links.`,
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
          "Stoke may not control the mouse and keyboard on this Mac yet. Ask the user to turn Stoke on in System Settings > Privacy & Security > Accessibility, then try again.",
      });
    }
    return state;
  });

  /** Captures with `screencapture`, optionally crops to `crop` (in the capture's points), and shrinks to `size`. */
  const captureImage = Effect.fn("ComputerControl.captureImage")(function* (
    source: ReadonlyArray<string>,
    size: MacosComputer.DisplayPoints,
    crop?: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly of: MacosComputer.DisplayPoints;
    },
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
          "Stoke may not see the screen on this Mac yet. Ask the user to turn Stoke on in System Settings > Privacy & Security > Screen & System Audio Recording, then quit and reopen Stoke. If it is already on, remove it with the minus button and add it again: a grant from an older Stoke no longer applies.",
      });
    }
    let input = full;
    if (crop !== undefined) {
      const pixels = pngSize(
        yield* fileSystem
          .readFile(full)
          .pipe(Effect.mapError((cause) => failed("Could not read the screenshot.", cause))),
      );
      if (pixels === null) return yield* failed("The screenshot was unreadable.");
      const scale = pixels.width / crop.of.width;
      const cropped = path.join(directory, "crop.png");
      const box = {
        x: Math.max(0, Math.round(crop.x * scale)),
        y: Math.max(0, Math.round(crop.y * scale)),
        width: Math.max(1, Math.round(crop.width * scale)),
        height: Math.max(1, Math.round(crop.height * scale)),
      };
      const cut = yield* run("/usr/bin/sips", [
        "--cropOffset",
        String(box.y),
        String(box.x),
        "-c",
        String(box.height),
        String(box.width),
        full,
        "--out",
        cropped,
      ]);
      if (cut.code !== 0)
        return yield* failed(`Could not zoom the screenshot: ${cut.stderr.trim()}`);
      input = cropped;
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
      input,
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

  /** The view a call works in: the app's front window, or a display. */
  const viewFor = Effect.fn("ComputerControl.viewFor")(function* (
    target: ComputerTargetOptions,
    state: DisplayState,
  ) {
    if (target.app !== undefined) {
      const { listing, window } = yield* findWindow(target.app);
      const view: View = {
        kind: "window",
        window,
        size: MacosBackground.windowScreenshotSize(window),
      };
      return { view, listing };
    }
    const index = target.display ?? 1;
    const displays =
      state.displays.length > 0
        ? state.displays
        : [{ name: "Main display", x: 0, y: 0, width: state.width, height: state.height }];
    const frame = displays[index - 1];
    if (frame === undefined || !Number.isInteger(index)) {
      return yield* invalid(
        `This Mac has ${displays.length} display${displays.length === 1 ? "" : "s"}; display is 1${displays.length > 1 ? ` to ${displays.length}` : ""}.`,
      );
    }
    const view: View = {
      kind: "screen",
      frontmostPid: state.frontmostPid,
      index,
      frame,
      size: MacosComputer.screenshotSize(frame),
    };
    return { view, listing: undefined };
  });

  const captureSource = (view: View): ReadonlyArray<string> =>
    view.kind === "window"
      ? ["-o", "-l", String(view.window.id)]
      : view.index === 1
        ? ["-m"]
        : ["-D", String(view.index)];

  const capture = (view: View) => captureImage(captureSource(view), view.size);

  /** Runs page JavaScript in a browser's front tab. */
  const inPage = Effect.fn("ComputerControl.inPage")(function* (
    app: string,
    kind: MacosBrowser.BrowserKind,
    javascript: string,
  ) {
    const reply = MacosBrowser.parseBrowserReply(
      yield* jxa(MacosBrowser.browserScript(app, kind, javascript)),
    );
    return reply;
  });

  const browserNote = Effect.fn("ComputerControl.browserNote")(function* (
    app: string,
    kind: MacosBrowser.BrowserKind,
    refusal: MacosBrowser.BrowserRefusal,
  ) {
    if (refusal === "no_window" || refusal === "failed") return undefined;
    const now = yield* Clock.currentTimeMillis;
    const last = browserNotes.get(fold(app));
    if (last !== undefined && now - last < BROWSER_NOTE_EVERY_MS) return undefined;
    browserNotes.set(fold(app), now);
    return refusal === "scripting_off"
      ? `${app}'s page is read through accessibility, which misses some controls. For reliable web work, ask the user to turn on ${MacosBrowser.scriptingSwitch(app, kind)}.`
      : `Stoke may not control ${app}. macOS may be asking the user now; otherwise ask them to turn on ${app} under Stoke in System Settings → Privacy & Security → Automation.`;
  });

  /** The view's element list, and for a browser its page. Never fails: a screenshot still helps. */
  const readElements = Effect.fn("ComputerControl.readElements")(function* (
    view: View,
    pid: number,
    root: MacosElements.ElementRoot,
    app: string | null,
  ) {
    const kind = app === null ? null : MacosBrowser.browserKind(app);
    let page: MacosBrowser.PageSnapshot | null = null;
    const notes: string[] = [];
    if (app !== null && kind !== null) {
      const reply = yield* inPage(app, kind, MacosBrowser.PAGE_SNAPSHOT_JS).pipe(Effect.result);
      if (Result.isSuccess(reply)) {
        if (Result.isSuccess(reply.success)) {
          const parsed = MacosBrowser.parsePageSnapshot(reply.success.success);
          if (Result.isSuccess(parsed)) page = parsed.success;
        } else {
          const note = yield* browserNote(app, kind, reply.success.failure.refusal);
          if (note !== undefined) notes.push(note);
        }
      }
    }
    const raw = yield* jxa(
      MacosElements.snapshotScript({
        pid,
        root,
        clip: viewFrame(view),
        skipWebArea: page !== null,
      }),
    ).pipe(Effect.map(MacosElements.parseSnapshot), Effect.result);
    const snapshot =
      Result.isSuccess(raw) && Result.isSuccess(raw.success) ? raw.success.success : null;
    const formatted =
      snapshot === null
        ? { text: "", refs: new Map<string, MacosElements.AxLocator>() }
        : MacosElements.formatElements(snapshot, { pid, root, toPixel: toPixel(view) });
    const refs = new Map<string, Locator>(formatted.refs);
    const lines = formatted.text === "" ? [] : [formatted.text];
    let browser: Seen["browser"] = null;
    if (page !== null && app !== null && kind !== null) {
      const viewport = MacosBrowser.pageViewport(
        page,
        snapshot?.webArea ?? null,
        snapshot?.window?.frame ?? viewFrame(view),
      );
      const formattedPage = MacosBrowser.formatPage(page, {
        app,
        browser: kind,
        viewport,
        toPixel: toPixel(view),
        firstRef: refs.size + 1,
        depth: 1,
      });
      lines.push(`web page ${quoted(page.title.slice(0, 80))}:`, ...formattedPage.lines);
      for (const [ref, locator] of formattedPage.refs) refs.set(ref, locator);
      browser = { app, kind, page, viewport };
    }
    return {
      text: lines.join("\n"),
      refs,
      browser,
      notes,
    };
  });

  // Each agent's refs are its own: another agent's screenshot of the same window leaves them be.
  const seenKey = (agent: ComputerAgent, target: ComputerTargetOptions) =>
    `${agent.key}\u0000${target.app === undefined ? `screen:${target.display ?? 1}` : `app:${fold(target.app)}`}`;
  const remember = (key: string, value: Seen) => {
    seen.delete(key);
    seen.set(key, value);
    for (const oldest of seen.keys()) {
      if (seen.size <= SEEN_MAX) break;
      seen.delete(oldest);
    }
  };

  /** Looks at the target: a screenshot, its elements, and what the agent needs to know with it. */
  const look = Effect.fn("ComputerControl.look")(function* (
    target: ComputerTargetOptions,
    state: DisplayState,
    agent: ComputerAgent,
  ) {
    const { view, listing } = yield* viewFor(target, state);
    const screenshot = yield* capture(view);
    const pid = view.kind === "window" ? view.window.pid : state.frontmostPid;
    const app = view.kind === "window" ? view.window.app : state.frontmostApp;
    const elements =
      state.accessibility && pid !== null
        ? yield* readElements(
            view,
            pid,
            view.kind === "window"
              ? {
                  kind: "window",
                  title: view.window.title,
                  x: view.window.x,
                  y: view.window.y,
                  width: view.window.width,
                  height: view.window.height,
                }
              : { kind: "focused" },
            app,
          )
        : null;
    remember(seenKey(agent, target), {
      view,
      refs: elements?.refs ?? new Map(),
      browser: elements?.browser ?? null,
    });
    const displays =
      view.kind === "screen" && state.displays.length > 1
        ? state.displays.map(
            (display, index) =>
              `${index + 1}: ${display.name} ${Math.round(display.width)}x${Math.round(display.height)}${index === 0 ? " (main)" : ""}`,
          )
        : undefined;
    const result: ComputerToolResult = {
      screenshot,
      ...(state.frontmostApp === null ? {} : { frontmostApp: state.frontmostApp }),
      ...(view.kind === "window"
        ? {
            window: view.window.title === "" ? view.window.app : view.window.title,
            ...(listing === undefined
              ? {}
              : { apps: [...MacosBackground.appsWithWindows(listing)] }),
          }
        : {}),
      ...(elements !== null && elements.text !== "" ? { elements: elements.text } : {}),
      ...(elements?.browser ? { page: MacosBrowser.pageLine(elements.browser.page) } : {}),
      ...(displays === undefined ? {} : { displays }),
      ...(elements !== null && elements.notes.length > 0 ? { note: elements.notes.join(" ") } : {}),
    };
    return result;
  });

  /** A zoomed look at part of the latest screenshot, at full detail. */
  const zoomed = Effect.fn("ComputerControl.zoomed")(function* (
    target: ComputerTargetOptions,
    state: DisplayState,
    region: ComputerRegion,
  ) {
    const { view } = yield* viewFor(target, state);
    if (
      region.width < 8 ||
      region.height < 8 ||
      region.x < 0 ||
      region.y < 0 ||
      region.x + region.width > view.size.width + 1 ||
      region.y + region.height > view.size.height + 1
    ) {
      return yield* invalid(
        `zoom must be inside the screenshot, which is ${view.size.width}x${view.size.height}, and at least 8 pixels each way.`,
      );
    }
    const frame = viewFrame(view);
    const ratio = frame.width / view.size.width;
    const crop = {
      x: region.x * ratio,
      y: region.y * ratio,
      width: region.width * ratio,
      height: region.height * ratio,
      of: { width: frame.width, height: frame.height },
    };
    // The crop at the screen's own resolution, within the usual screenshot size.
    const size = MacosComputer.screenshotSize({ width: crop.width * 2, height: crop.height * 2 });
    const screenshot = yield* captureImage(captureSource(view), size, crop);
    return {
      screenshot,
      ...(state.frontmostApp === null ? {} : { frontmostApp: state.frontmostApp }),
      zoom: region,
      note: "Zoomed in to read detail. Actions still take the full screenshot's pixels.",
    } satisfies ComputerToolResult;
  });

  /** Opens an app or a web address; in background mode without bringing it forward. */
  const open = Effect.fn("ComputerControl.open")(function* (
    action: ComputerAction,
    app: string | undefined,
    background: boolean,
  ) {
    const url = action.url?.trim();
    if (url !== undefined && url !== "" && !isWebAddress(url)) {
      return yield* invalid("open takes an http or https address in url.");
    }
    if ((url === undefined || url === "") && app === undefined) {
      return yield* invalid("open needs app, url, or both.");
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
    return outcome(`opened ${url !== undefined && url !== "" ? url : app}`);
  });

  /** Waits for the screen to stop changing, up to a limit, after a step that may load something. */
  const settle = Effect.fn("ComputerControl.settle")(function* (
    view: View,
    load: boolean,
    long: boolean,
  ) {
    yield* Effect.sleep(QUICK_SETTLE);
    if (!load) return;
    const started = yield* Clock.currentTimeMillis;
    let previous = yield* capture(view).pipe(Effect.option);
    const limit = long ? OPEN_SETTLE_MAX_MS : SETTLE_MAX_MS;
    while ((yield* Clock.currentTimeMillis) - started < limit) {
      yield* Effect.sleep(SETTLE_POLL);
      const current = yield* capture(view).pipe(Effect.option);
      if (current._tag === "None" || previous._tag === "None") return;
      if (current.value.data === previous.value.data) return;
      previous = current;
    }
  });

  /** The whole-screen pointer and keyboard: real events, as a person's. */
  const foregroundStep = Effect.fn("ComputerControl.foregroundStep")(function* (
    step: ComputerAction,
    view: Extract<View, { kind: "screen" }>,
  ) {
    const planned = MacosComputer.planAction(step, view.frame);
    if (Result.isFailure(planned)) return yield* invalid(planned.failure);
    if (
      view.frontmostPid === null ||
      (yield* jxa(MacosComputer.actionScript(planned.success, view.frontmostPid))) !== "ok"
    ) {
      return yield* new ComputerToolError({
        code: "front_app_changed",
        reason:
          "The foreground app changed or could not be confirmed. Input stopped and may be partial. Take a new screenshot before continuing.",
      });
    }
    const point =
      step.x !== undefined && step.y !== undefined ? fromPixel(view, step.x, step.y) : null;
    return outcome(step.action, point);
  });

  /** One app's window without its focus: accessibility first, then events posted to it alone. */
  const backgroundStep = Effect.fn("ComputerControl.backgroundStep")(function* (
    step: ComputerAction,
    window: MacosBackground.AppWindow,
  ) {
    const steps = MacosBackground.planBackgroundAction(step, window);
    if (Result.isFailure(steps)) return yield* invalid(steps.failure);
    const report = yield* jxa(MacosBackground.backgroundScript(window.pid, steps.success)).pipe(
      Effect.flatMap((text) =>
        decodeBackgroundReport(text).pipe(
          Effect.mapError((cause) => failed("macOS answered with an unreadable report.", cause)),
        ),
      ),
    );
    if (report.typeFrom !== undefined) {
      const rest = MacosBackground.remainingTypeSteps(steps.success, report.typeFrom);
      yield* jxa(MacosComputer.backgroundTypeScript(rest, window.pid));
    }
    const view: View = {
      kind: "window",
      window,
      size: MacosBackground.windowScreenshotSize(window),
    };
    const point =
      step.x !== undefined && step.y !== undefined ? fromPixel(view, step.x, step.y) : null;
    return outcome(
      report.done.join(", ") || step.action,
      point,
      MacosBackground.backgroundNotes(report),
    );
  });

  /** A step at pixels or the focused element, through the page when a background browser allows it. */
  const pixelStep = Effect.fn("ComputerControl.pixelStep")(function* (
    step: ComputerAction,
    current: Seen,
  ) {
    const view = current.view;
    if (view.kind === "screen") return yield* foregroundStep(step, view);
    const browser = current.browser;
    if (browser !== null && browser.viewport !== null) {
      const viewport = browser.viewport;
      const pageOp = ((): MacosBrowser.PageOperation | null => {
        if (step.action === "click" && step.x !== undefined && step.y !== undefined) {
          const global = fromPixel(view, step.x, step.y);
          const at = MacosBrowser.toPage(viewport, browser.page, global.x, global.y);
          return at === null || (step.modifiers?.length ?? 0) > 0
            ? null
            : {
                op: "click",
                x: at.x,
                y: at.y,
                button: step.button ?? "left",
                clickCount: step.clickCount ?? 1,
              };
        }
        if (step.action === "scroll") {
          const global =
            step.x !== undefined && step.y !== undefined ? fromPixel(view, step.x, step.y) : null;
          const at =
            global === null
              ? null
              : MacosBrowser.toPage(viewport, browser.page, global.x, global.y);
          if (global !== null && at === null) return null;
          return {
            op: "scroll",
            ...(at === null ? {} : { x: at.x, y: at.y }),
            deltaX: step.deltaX ?? 0,
            deltaY: step.deltaY ?? 0,
          };
        }
        if (step.action === "type" && step.text !== undefined && step.text !== "") {
          return { op: "type", text: step.text, replace: false };
        }
        if (step.action === "key" && step.keys !== undefined) {
          const parts = step.keys
            .toLowerCase()
            .split("+")
            .map((part) => part.trim());
          const key = parts.at(-1) ?? "";
          const modifiers = parts
            .slice(0, -1)
            .map((part) =>
              part === "command" || part === "meta"
                ? "cmd"
                : part === "option"
                  ? "alt"
                  : part === "control"
                    ? "ctrl"
                    : part,
            );
          const selectAll =
            key === "a" && (modifiers.includes("cmd") || modifiers.includes("ctrl"));
          // ⌘ shortcuts go through accessibility and the menus; arrows and the like as real keys.
          if (!selectAll && (modifiers.includes("cmd") || !MacosBrowser.PAGE_KEYS.has(key)))
            return null;
          return { op: "key", key, modifiers };
        }
        return null;
      })();
      if (pageOp !== null) {
        const reply = yield* inPage(browser.app, browser.kind, MacosBrowser.pageActJs(pageOp));
        if (Result.isSuccess(reply)) {
          const report = MacosBrowser.parsePageReport(reply.success, undefined);
          if (
            Result.isSuccess(report) &&
            report.success.done !== "dom-insert-failed" &&
            report.success.done !== "unknown-key"
          ) {
            const point =
              step.x !== undefined && step.y !== undefined ? fromPixel(view, step.x, step.y) : null;
            return outcome(report.success.done, point);
          }
        }
      }
    }
    return yield* backgroundStep(step, view.window);
  });

  /** The pixel of a global point in the view, or why the element can't be reached there. */
  const pixelOf = (
    current: Seen,
    point: { readonly x: number; readonly y: number } | null,
    ref: string,
  ) => {
    const pixel = point === null ? null : toPixel(current.view)(point.x, point.y);
    return pixel === null
      ? Effect.fail(
          new ComputerToolError({
            code: "element_not_found",
            reason: `${ref} is outside the screenshot. Scroll to it (scroll with ref), then try again.`,
          }),
        )
      : Effect.succeed(pixel);
  };

  /** A step on an accessibility element: pressed, focused or typed into without the pointer when it can be. */
  const axStep = Effect.fn("ComputerControl.axStep")(function* (
    step: ComputerAction,
    ref: string,
    locator: MacosElements.AxLocator,
    current: Seen,
  ) {
    const act = (operation: MacosElements.ElementOperation) =>
      jxa(MacosElements.elementScript(locator, operation)).pipe(
        Effect.flatMap((text) => {
          const report = MacosElements.parseElementReport(text, ref);
          return Result.isSuccess(report)
            ? Effect.succeed(report.success)
            : Effect.fail(
                new ComputerToolError({ code: "element_not_found", reason: report.failure }),
              );
        }),
      );
    const atElement = (
      frame: MacosElements.Frame | null,
      fallback?: { readonly x: number; readonly y: number },
    ) => pixelOf(current, fallback ?? centerOf(frame ?? locator.frame), ref);
    switch (step.action) {
      case "click": {
        const plain =
          (step.button ?? "left") === "left" &&
          (step.clickCount ?? 1) === 1 &&
          (step.modifiers?.length ?? 0) === 0;
        if (plain) {
          const report = yield* act({ kind: "press" });
          if (report.done !== "none")
            return outcome(`${ref} ${report.done}`, centerOf(report.frame));
          const pixel = yield* atElement(report.frame, report.pointAt);
          return yield* pixelStep({ ...step, ref: undefined, x: pixel.x, y: pixel.y }, current);
        }
        const pixel = yield* atElement(locator.frame);
        return yield* pixelStep({ ...step, ref: undefined, x: pixel.x, y: pixel.y }, current);
      }
      case "type": {
        const text = step.text ?? "";
        if (text === "") return yield* invalid("type needs text.");
        const report = yield* act({ kind: "type", text, replace: step.replace === true });
        if (report.typeAfter !== true)
          return outcome(`${ref} ${report.done}`, centerOf(report.frame));
        if (report.pointAt !== undefined) {
          const pixel = yield* atElement(report.frame, report.pointAt);
          yield* pixelStep({ action: "click", x: pixel.x, y: pixel.y }, current);
        }
        if (report.selectAllFirst === true)
          yield* pixelStep({ action: "key", keys: "cmd+a" }, current);
        const typed = yield* pixelStep({ action: "type", text }, current);
        return outcome(`${ref} focused, ${typed.done}`, centerOf(report.frame), typed.notes);
      }
      case "scroll": {
        const report = yield* act({ kind: "reveal" });
        const hasDelta = (step.deltaX ?? 0) !== 0 || (step.deltaY ?? 0) !== 0;
        if (!hasDelta && report.done !== "none") return outcome(`${ref} ${report.done}`);
        const pixel = yield* atElement(report.frame, report.pointAt);
        if (!hasDelta) return outcome(`${ref} could not be scrolled to`, null);
        return yield* pixelStep({ ...step, ref: undefined, x: pixel.x, y: pixel.y }, current);
      }
      case "key": {
        yield* act({ kind: "focus" });
        return yield* pixelStep({ ...step, ref: undefined }, current);
      }
      case "move":
      case "drag": {
        const pixel = yield* atElement(locator.frame);
        return yield* pixelStep({ ...step, ref: undefined, x: pixel.x, y: pixel.y }, current);
      }
      default:
        return yield* invalid(`${step.action} doesn't take ref.`);
    }
  });

  /** A step on a page element, through the page; on the whole screen, clicks still use the real pointer. */
  const domStep = Effect.fn("ComputerControl.domStep")(function* (
    step: ComputerAction,
    ref: string,
    locator: MacosBrowser.DomLocator,
    current: Seen,
  ) {
    const page = (operation: MacosBrowser.PageOperation) =>
      inPage(locator.app, locator.browser, MacosBrowser.pageActJs(operation)).pipe(
        Effect.flatMap((reply) => {
          if (Result.isFailure(reply)) {
            return Effect.fail(
              failed(`${locator.app} would not run the page action: ${reply.failure.message}`),
            );
          }
          const report = MacosBrowser.parsePageReport(reply.success, ref);
          return Result.isSuccess(report)
            ? Effect.succeed(report.success)
            : Effect.fail(
                new ComputerToolError({ code: "element_not_found", reason: report.failure }),
              );
        }),
      );
    const viewport = current.browser?.viewport ?? null;
    const screenPoint = (rect: readonly [number, number, number, number] | undefined) =>
      rect === undefined || viewport === null
        ? null
        : MacosBrowser.toScreen(viewport, rect[0] + rect[2] / 2, rect[1] + rect[3] / 2);
    const foreground = current.view.kind === "screen";
    switch (step.action) {
      case "click": {
        if (foreground && viewport !== null) {
          // A trusted click: some pages ignore script clicks for menus and pickers.
          const revealed = yield* page({ op: "reveal", id: locator.id });
          const pixel = yield* pixelOf(current, screenPoint(revealed.rect), ref);
          return yield* pixelStep({ ...step, ref: undefined, x: pixel.x, y: pixel.y }, current);
        }
        const report = yield* page({
          op: "click",
          id: locator.id,
          button: step.button ?? "left",
          clickCount: step.clickCount ?? 1,
        });
        return outcome(`${ref} ${report.done}`, screenPoint(report.rect));
      }
      case "type": {
        const text = step.text ?? "";
        if (text === "") return yield* invalid("type needs text.");
        const report = yield* page({
          op: "type",
          id: locator.id,
          text,
          replace: step.replace === true,
        });
        if (report.done === "no-option") {
          return yield* invalid(`${ref} has no option matching ${quoted(text)}.`);
        }
        if (report.done === "dom-insert-failed" && foreground) {
          const pixel = yield* pixelOf(current, screenPoint(report.rect), ref);
          yield* pixelStep({ action: "click", x: pixel.x, y: pixel.y }, current);
          if (step.replace === true) yield* pixelStep({ action: "key", keys: "cmd+a" }, current);
          const typed = yield* pixelStep({ action: "type", text }, current);
          return outcome(`${ref} ${typed.done}`, screenPoint(report.rect));
        }
        return outcome(
          `${ref} ${report.done}`,
          screenPoint(report.rect),
          report.done === "dom-insert-failed"
            ? [
                `${ref} took no text through the page. Check the screenshot; click it and type, or leave out app.`,
              ]
            : [],
        );
      }
      case "key": {
        if (foreground) {
          // Real keys into the focused element do what a person's would, caret and scrolling included.
          yield* page({ op: "focus", id: locator.id });
          return yield* pixelStep({ ...step, ref: undefined }, current);
        }
        const parts = (step.keys ?? "")
          .toLowerCase()
          .split("+")
          .map((part) => part.trim());
        const report = yield* page({
          op: "key",
          id: locator.id,
          key: parts.at(-1) ?? "",
          modifiers: parts.slice(0, -1),
        });
        if (report.done === "unknown-key")
          return yield* invalid(`Unknown key in ${quoted(step.keys ?? "")}.`);
        return outcome(`${ref} ${report.done}`, screenPoint(report.rect));
      }
      case "scroll": {
        const hasDelta = (step.deltaX ?? 0) !== 0 || (step.deltaY ?? 0) !== 0;
        const report = yield* page(
          hasDelta
            ? { op: "scroll", id: locator.id, deltaX: step.deltaX ?? 0, deltaY: step.deltaY ?? 0 }
            : { op: "reveal", id: locator.id },
        );
        return outcome(`${ref} ${report.done}`, screenPoint(report.rect));
      }
      case "move":
      case "drag": {
        const revealed = yield* page({ op: "reveal", id: locator.id });
        const pixel = yield* pixelOf(current, screenPoint(revealed.rect), ref);
        return yield* pixelStep({ ...step, ref: undefined, x: pixel.x, y: pixel.y }, current);
      }
      default:
        return yield* invalid(`${step.action} doesn't take ref.`);
    }
  });

  const runStep = Effect.fn("ComputerControl.runStep")(function* (
    step: ComputerAction,
    target: ComputerTargetOptions,
    state: DisplayState,
    agent: ComputerAgent,
  ) {
    if (step.action === "wait") {
      const seconds = Math.min(COMPUTER_WAIT_MAX_SECONDS, Math.max(0, step.seconds ?? 1));
      yield* Effect.sleep(`${Math.round(seconds * 1000)} millis`);
      return outcome(`waited ${seconds}s`);
    }
    if (step.action === "open") return yield* open(step, target.app, target.app !== undefined);
    // Each step works on what the agent last saw, refreshed if a step before it opened a window.
    let current = seen.get(seenKey(agent, target));
    if (current === undefined || (step.ref === undefined && target.app !== undefined)) {
      const { view } = yield* viewFor(target, state);
      current = { view, refs: current?.refs ?? new Map(), browser: current?.browser ?? null };
    }
    const ref = step.ref?.trim();
    if (ref !== undefined && ref !== "") {
      const locator = current.refs.get(ref);
      if (locator === undefined) {
        return yield* new ComputerToolError({
          code: "element_not_found",
          reason: `${ref} isn't in the elements of your latest screenshot${target.app === undefined ? "" : ` of ${target.app}`}. Take a new screenshot and use its refs.`,
        });
      }
      return locator.kind === "dom"
        ? yield* domStep(step, ref, locator, current)
        : yield* axStep(step, ref, locator, current);
    }
    return yield* pixelStep(step, current);
  });

  const screenshot = Effect.fn("ComputerControl.screenshot")(function* (
    request: ComputerScreenshotRequest,
    agent: ComputerAgent,
  ) {
    const state = yield* ready(false);
    yield* session.begin(agent, {
      app: request.app ?? null,
      reaches: request.app ?? state.frontmostApp,
      input: false,
      requireFree: request.automatic === true,
    });
    if (request.automatic && state.userActive) {
      return yield* new ComputerToolError({
        code: "busy",
        reason:
          "The Mac has recent keyboard or pointer activity. Try again when idle or use a background app.",
      });
    }
    if (request.zoom !== undefined) return yield* zoomed(request, state, request.zoom);
    const result = yield* look(request, state, agent);
    if (request.app === undefined) yield* session.sawFront(agent, state.frontmostApp);
    return result;
  }, session.guard);

  const act = Effect.fn("ComputerControl.act")(function* (
    request: ComputerActRequest,
    agent: ComputerAgent,
  ) {
    const steps = request.steps;
    if (steps.length === 0)
      return yield* invalid("Give action, or steps with at least one action.");
    const onlyOpens = steps.every((step) => step.action === "open" || step.action === "wait");
    let state = yield* ready(!onlyOpens);
    yield* session.begin(agent, {
      app: request.app ?? null,
      reaches: request.app ?? state.frontmostApp,
      input: true,
    });
    if (request.app === undefined && !onlyOpens)
      yield* session.checkFront(agent, state.frontmostApp);
    const refresh = Effect.fn("ComputerControl.refresh")(function* (
      previous: DisplayState,
      needsInput: boolean,
    ) {
      const next = yield* ready(needsInput);
      if (request.app === undefined && next.frontmostApp !== previous.frontmostApp) {
        yield* session.begin(agent, { app: null, reaches: next.frontmostApp, input: false });
      }
      return next;
    });
    const done: string[] = [];
    const notes: string[] = [];
    let stoppedAt: { readonly index: number; readonly error: ComputerToolError } | undefined;
    let load = false;
    let long = false;
    let opening = false;
    for (const [index, step] of steps.entries()) {
      if (index > 0) {
        yield* Effect.sleep(STEP_GAP);
        if (steps[index - 1]!.action === "open") {
          state = yield* refresh(state, !onlyOpens);
        } else if (opening && step.action !== "wait" && request.app === undefined) {
          // A slow app comes forward during the wait. If the user is active the change may be theirs.
          const next = yield* refresh(state, !onlyOpens);
          if (!next.userActive) state = next;
        }
      }
      opening = step.action === "open" || (opening && step.action === "wait");
      const result = yield* runStep(step, request, state, agent).pipe(Effect.result);
      if (Result.isFailure(result)) {
        if (steps.length === 1 || !STEP_ERRORS.has(result.failure.code)) {
          return yield* result.failure;
        }
        stoppedAt = { index, error: result.failure };
        break;
      }
      if (step.action === "open") seen.delete(seenKey(agent, request));
      done.push(
        `${index + 1}. ${step.action}${step.ref === undefined ? "" : ` ${step.ref}`}: ${result.success.done}`,
      );
      notes.push(...result.success.notes);
      load ||= mayLoad(step);
      long ||= step.action === "open";
      yield* session.working(agent, request.app ?? null, result.success.point);
    }
    const settledState = yield* refresh(state, false);
    const { view } = yield* viewFor(request, settledState).pipe(
      Effect.orElseSucceed(() => ({ view: undefined })),
    );
    if (view !== undefined) yield* settle(view, load, long);
    const after = yield* refresh(settledState, false);
    const result = yield* look(request, after, agent);
    if (request.app === undefined) yield* session.sawFront(agent, after.frontmostApp);
    if (stoppedAt !== undefined) {
      notes.unshift(
        `Step ${stoppedAt.index + 1} (${steps[stoppedAt.index]!.action}) failed, so the rest were skipped: ${stoppedAt.error.reason}`,
      );
    }
    if (result.note !== undefined) notes.push(result.note);
    return {
      ...result,
      ...(steps.length > 1 ? { done } : {}),
      ...(notes.length === 0 ? {} : { note: [...new Set(notes)].join(" ") }),
    } satisfies ComputerToolResult;
  }, session.guard);

  // Stop on the Mac interrupts either at once.
  return ComputerControl.of({ screenshot, act, pool: yield* DesktopPool.make });
});

export const layer = Layer.effect(ComputerControl, make);
