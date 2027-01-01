import { type ComputerAction, COMPUTER_TYPE_TEXT_MAX_LENGTH } from "@t3tools/contracts";
import * as Result from "effect/Result";

/**
 * Input and screenshots on the cloud computer's Linux desktop (X display :1), as shell run
 * through the machine's exec API. Every value placed in a script comes from a fixed table or is a
 * finite number; typed text and addresses travel on stdin, never in the script.
 */

export interface ScreenSize {
  readonly width: number;
  readonly height: number;
}

/** The desktop size PutmanCode starts, close to what computer-use models are trained on. */
export const CLOUD_SCREEN: ScreenSize = { width: 1280, height: 800 };

export interface DesktopCommand {
  readonly script: string;
  readonly stdin?: string;
}

// The Linux habit for shortcuts is ctrl; agents raised on the Mac tools send cmd.
const MODIFIERS: Record<string, string> = {
  cmd: "ctrl",
  command: "ctrl",
  meta: "ctrl",
  ctrl: "ctrl",
  control: "ctrl",
  super: "super",
  shift: "shift",
  alt: "alt",
  option: "alt",
  opt: "alt",
};

const NAMED_KEYS: Record<string, string> = {
  return: "Return",
  enter: "Return",
  tab: "Tab",
  space: "space",
  delete: "BackSpace",
  backspace: "BackSpace",
  forwarddelete: "Delete",
  escape: "Escape",
  esc: "Escape",
  home: "Home",
  end: "End",
  pageup: "Prior",
  pagedown: "Next",
  left: "Left",
  right: "Right",
  up: "Up",
  down: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  arrowup: "Up",
  arrowdown: "Down",
  "=": "equal",
  "-": "minus",
  "]": "bracketright",
  "[": "bracketleft",
  "'": "apostrophe",
  ";": "semicolon",
  "\\": "backslash",
  ",": "comma",
  "/": "slash",
  ".": "period",
  "`": "grave",
};

/** A combo such as cmd+shift+t as an xdotool keysym chord, such as ctrl+shift+t. */
export const xKeyCombo = (keys: string): Result.Result<string, string> => {
  const parts = keys.trim() === "+" ? ["+"] : keys.trim().split("+");
  if (parts.some((part) => part.trim() === "")) {
    return Result.fail(`"${keys}" is not a key combo. Write it like ctrl+shift+t.`);
  }
  const chord: string[] = [];
  for (const [index, raw] of parts.entries()) {
    const part = raw.trim();
    const name = part.length === 1 ? part.toLowerCase() : part.toLowerCase().replace(/[\s_-]/g, "");
    const last = index === parts.length - 1;
    const modifier = MODIFIERS[name];
    if (modifier !== undefined) {
      if (!chord.includes(modifier)) chord.push(modifier);
      continue;
    }
    if (!last) {
      return Result.fail(
        `"${part}" in "${keys}" is not a modifier. Use ctrl, shift, alt or super.`,
      );
    }
    const function_ = /^f([1-9]|1\d|2[0-4])$/.exec(name);
    const key =
      NAMED_KEYS[name] ??
      (function_ ? `F${function_[1]}` : /^[a-z0-9]$/.test(name) ? name : undefined);
    if (key === undefined) {
      return Result.fail(
        `Unknown key "${part}". Use return, escape, tab, space, delete, forwarddelete, up, down, left, right, home, end, pageup, pagedown, f1 to f24, or one US keyboard character. Use the type action for text.`,
      );
    }
    chord.push(key);
  }
  return Result.succeed(chord.join("+"));
};

const BUTTONS = { left: 1, middle: 2, right: 3 } as const;
const MAX_SCROLL_LINES = 100;
const DRAG_STEPS = 12;

// Compare frames on the desktop so even a changing page sends only one image over the wire.
const report = (settle: boolean) =>
  [
    'dir="$(mktemp -d)" || exit 1',
    'trap \'rm -f "$dir/current.jpg" "$dir/previous.jpg"; rmdir "$dir"\' EXIT',
    'capture() { scrot -o -q 70 "$dir/current.jpg" || exit 1; }',
    ...(settle
      ? [
          "sleep 0.15",
          "capture",
          "for i in 1 2 3 4 5 6 7 8 9 10; do",
          '  mv "$dir/current.jpg" "$dir/previous.jpg" || exit 1',
          "  sleep 0.15",
          "  capture",
          '  if cmp -s "$dir/previous.jpg" "$dir/current.jpg"; then break; fi',
          "done",
        ]
      : ["capture"]),
    "printf 'WINDOW:%s\\n' \"$(xdotool getactivewindow getwindowname 2>/dev/null | head -c 300 | tr -d '\\n')\"",
    "printf 'SIZE:%s\\n' \"$(xdotool getdisplaygeometry 2>/dev/null)\"",
    'base64 -w0 "$dir/current.jpg"',
  ].join("\n");

export const screenshotCommand: DesktopCommand = { script: report(false) };

const holdKeys = (modifiers: ReadonlyArray<string>) =>
  modifiers.length === 0 ? "" : ` keydown ${modifiers.join(" ")}`;
const releaseKeys = (modifiers: ReadonlyArray<string>) =>
  modifiers.length === 0 ? "" : ` keyup ${modifiers.toReversed().join(" ")}`;

const modifierKeys = (modifiers: ComputerAction["modifiers"]) => [
  ...new Set((modifiers ?? []).map((modifier) => MODIFIERS[modifier]!)),
];

const isWebAddress = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

/** One action's input, before any screenshot: its script and the stdin lines it reads, in order. */
interface DesktopInput {
  readonly script: string;
  readonly stdin: ReadonlyArray<string>;
}

// Typed text travels on stdin as one base64 line per type step, so several fit in one call.
const TYPE_FROM_STDIN =
  "IFS= read -r t && printf '%s' \"$t\" | base64 -d | xdotool type --delay 8 --file -";

const DESKTOP_WAIT_MAX_SECONDS = 10;

/** One action as shell. Pixels are screen pixels. */
const desktopInput = (
  action: ComputerAction,
  screen: ScreenSize,
): Result.Result<DesktopInput, string> => {
  const point = (
    x: number | undefined,
    y: number | undefined,
    names: string,
  ): Result.Result<string, string> => {
    if (x === undefined || y === undefined) return Result.fail(`${action.action} needs ${names}.`);
    if (x < 0 || y < 0 || x > screen.width || y > screen.height) {
      return Result.fail(
        `(${x}, ${y}) is outside the screenshot, which is ${screen.width}x${screen.height}. Take a new screenshot and use its pixels.`,
      );
    }
    return Result.succeed(
      `${Math.min(screen.width - 1, Math.round(x))} ${Math.min(screen.height - 1, Math.round(y))}`,
    );
  };
  const input = (script: string, stdin: ReadonlyArray<string> = []) =>
    Result.succeed<DesktopInput>({ script, stdin });

  // xdotool --sync waits for motion even when the pointer is already at the target.
  switch (action.action) {
    case "move":
      return Result.flatMap(point(action.x, action.y, "x and y"), (at) =>
        input(`xdotool mousemove ${at}`),
      );
    case "click": {
      const clickCount = action.clickCount ?? 1;
      if (!Number.isInteger(clickCount) || clickCount < 1 || clickCount > 3) {
        return Result.fail("clickCount is 1, 2 or 3.");
      }
      const modifiers = modifierKeys(action.modifiers);
      const button = BUTTONS[action.button ?? "left"];
      return Result.flatMap(point(action.x, action.y, "x and y"), (at) =>
        input(
          `xdotool mousemove ${at}${holdKeys(modifiers)} click --repeat ${clickCount} --delay 80 ${button}${releaseKeys(modifiers)}`,
        ),
      );
    }
    case "drag": {
      const modifiers = modifierKeys(action.modifiers);
      return Result.flatMap(point(action.x, action.y, "x and y"), (from) =>
        Result.flatMap(point(action.toX, action.toY, "toX and toY"), () => {
          const [x0, y0] = from.split(" ").map(Number) as [number, number];
          const x1 = Math.min(screen.width - 1, Math.round(action.toX!));
          const y1 = Math.min(screen.height - 1, Math.round(action.toY!));
          const path = Array.from({ length: DRAG_STEPS }, (_, index) => {
            const step = index + 1;
            return `mousemove ${Math.round(x0 + ((x1 - x0) * step) / DRAG_STEPS)} ${Math.round(y0 + ((y1 - y0) * step) / DRAG_STEPS)} sleep 0.01`;
          }).join(" ");
          return input(
            `xdotool mousemove ${from}${holdKeys(modifiers)} mousedown 1 sleep 0.05 ${path} mouseup 1${releaseKeys(modifiers)}`,
          );
        }),
      );
    }
    case "scroll": {
      const clamp = (value: number | undefined) =>
        Math.max(-MAX_SCROLL_LINES, Math.min(MAX_SCROLL_LINES, Math.round(value ?? 0)));
      const lines = clamp(action.deltaY);
      const columns = clamp(action.deltaX);
      if (lines === 0 && columns === 0) {
        return Result.fail("scroll needs deltaY or deltaX of at least one line.");
      }
      // X buttons 4 to 7 scroll up, down, left and right.
      const wheel = [
        lines === 0 ? "" : ` click --repeat ${Math.abs(lines)} --delay 20 ${lines > 0 ? 5 : 4}`,
        columns === 0
          ? ""
          : ` click --repeat ${Math.abs(columns)} --delay 20 ${columns > 0 ? 7 : 6}`,
      ].join("");
      if (action.x === undefined && action.y === undefined) return input(`xdotool${wheel}`);
      return Result.flatMap(point(action.x, action.y, "both x and y, or neither"), (at) =>
        input(`xdotool mousemove ${at}${wheel}`),
      );
    }
    case "type": {
      const text = action.text ?? "";
      if (text === "") return Result.fail("type needs text.");
      if (text.length > COMPUTER_TYPE_TEXT_MAX_LENGTH) {
        return Result.fail(
          `type takes at most ${COMPUTER_TYPE_TEXT_MAX_LENGTH} characters at once. Split the text.`,
        );
      }
      return input(TYPE_FROM_STDIN, [
        Buffer.from(text.replaceAll("\r\n", "\n"), "utf8").toString("base64"),
      ]);
    }
    case "key": {
      if (action.keys === undefined) return Result.fail("key needs keys, such as ctrl+c.");
      return Result.flatMap(xKeyCombo(action.keys), (chord) =>
        input(`xdotool key --clearmodifiers ${chord}`),
      );
    }
    case "open": {
      const url = action.url?.trim() ?? "";
      if (!isWebAddress(url)) {
        return Result.fail("open on the cloud computer needs url, an http or https address.");
      }
      // Waits for the page to start drawing before the screenshot.
      return input(
        'IFS= read -r url && setsid -f xdg-open "$url" >/dev/null 2>&1 </dev/null && sleep 2',
        [new URL(url).href],
      );
    }
    case "wait": {
      const seconds = Math.min(DESKTOP_WAIT_MAX_SECONDS, Math.max(0, action.seconds ?? 1));
      return input(`sleep ${seconds.toFixed(2)}`);
    }
  }
};

/** The script for one action followed by a screenshot. Pixels are screen pixels. */
export const desktopActionCommand = (
  action: ComputerAction,
  screen: ScreenSize,
): Result.Result<DesktopCommand, string> => desktopStepsCommand([action], screen);

/** The steps in order, a pause between them, then one screenshot. Stops at the first that fails. */
export const desktopStepsCommand = (
  steps: ReadonlyArray<ComputerAction>,
  screen: ScreenSize,
): Result.Result<DesktopCommand, string> => {
  if (steps.length === 0) return Result.fail("Give action, or steps with at least one action.");
  const scripts: string[] = [];
  const stdin: string[] = [];
  for (const [index, step] of steps.entries()) {
    const input = desktopInput(step, screen);
    if (Result.isFailure(input)) {
      return Result.fail(
        steps.length === 1 ? input.failure : `Step ${index + 1}: ${input.failure}`,
      );
    }
    if (index > 0) scripts.push("sleep 0.12");
    scripts.push(`${input.success.script} || return ${index + 1}`);
    stdin.push(...input.success.stdin);
  }
  return Result.succeed({
    script: [
      "run_steps() {",
      ...scripts,
      "}",
      "failed=0",
      "run_steps || failed=$?",
      'printf "FAILED:%s\\n" "$failed"',
      report(true),
    ].join("\n"),
    ...(stdin.length === 0 ? {} : { stdin: `${stdin.join("\n")}\n` }),
  });
};

export interface DesktopReport {
  readonly window: string | undefined;
  readonly size: ScreenSize | undefined;
  readonly done?: readonly string[];
  readonly note?: string;
  readonly jpegBase64: string;
}

/** Reads the step status, window and size lines, then the image. */
export const parseDesktopReport = (
  stdout: string,
  steps: ReadonlyArray<ComputerAction> = [],
): Result.Result<DesktopReport, string> => {
  const lines = stdout.trimEnd().split("\n");
  const image = lines.at(-1)?.trim() ?? "";
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image) || image.length < 100) {
    return Result.fail("The cloud computer sent no screenshot.");
  }
  const field = (name: string) =>
    lines.find((line) => line.startsWith(`${name}:`))?.slice(name.length + 1);
  const failedStep = steps.length === 0 ? 0 : Number(field("FAILED"));
  if (
    steps.length > 0 &&
    (!Number.isInteger(failedStep) || failedStep < 0 || failedStep > steps.length)
  ) {
    return Result.fail(
      "The cloud computer did not confirm which steps ran. Check the screen before retrying.",
    );
  }
  const completed = failedStep > 0 ? steps.slice(0, failedStep - 1) : steps;
  const window = field("WINDOW")?.trim();
  const geometry = /^(\d+) (\d+)$/.exec(field("SIZE")?.trim() ?? "");
  return Result.succeed({
    window: window === undefined || window === "" ? undefined : window,
    size: geometry ? { width: Number(geometry[1]), height: Number(geometry[2]) } : undefined,
    ...(steps.length > 1
      ? { done: completed.map((step, index) => `${index + 1}. ${step.action}`) }
      : {}),
    ...(failedStep > 0
      ? {
          note: `Step ${failedStep} (${steps[failedStep - 1]!.action}) failed. ${failedStep < steps.length ? "Later steps were skipped. " : ""}Check the screenshot before retrying.`,
        }
      : {}),
    jpegBase64: image,
  });
};
