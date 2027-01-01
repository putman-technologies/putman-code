import {
  type ComputerAction,
  type ComputerModifier,
  COMPUTER_TYPE_TEXT_MAX_LENGTH,
} from "@t3tools/contracts";
import * as Result from "effect/Result";

/**
 * Screen control on macOS through JavaScript for Automation. The scripts run as children of
 * PutmanCode, so macOS checks PutmanCode's own Screen Recording and Accessibility grants.
 * Everything that can be wrong is decided here, in plain functions; the scripts only post events.
 */

export interface DisplayPoints {
  readonly width: number;
  readonly height: number;
}

/** A display in global points: the main display's top-left corner is 0,0. */
export interface DisplayFrame extends DisplayPoints {
  readonly x: number;
  readonly y: number;
}

// Near the size computer-use models are trained on; larger images are downscaled by providers anyway.
const SCREENSHOT_MAX_WIDTH = 1280;
const SCREENSHOT_MAX_HEIGHT = 800;

export const screenshotSize = (display: DisplayPoints): DisplayPoints => {
  const scale = Math.min(
    1,
    SCREENSHOT_MAX_WIDTH / display.width,
    SCREENSHOT_MAX_HEIGHT / display.height,
  );
  return {
    width: Math.max(1, Math.round(display.width * scale)),
    height: Math.max(1, Math.round(display.height * scale)),
  };
};

const MODIFIERS: Record<ComputerModifier, { readonly keyCode: number; readonly flag: number }> = {
  cmd: { keyCode: 0x37, flag: 0x100000 },
  shift: { keyCode: 0x38, flag: 0x20000 },
  alt: { keyCode: 0x3a, flag: 0x80000 },
  ctrl: { keyCode: 0x3b, flag: 0x40000 },
};

const MODIFIER_NAMES: Record<string, ComputerModifier> = {
  cmd: "cmd",
  command: "cmd",
  meta: "cmd",
  super: "cmd",
  shift: "shift",
  alt: "alt",
  option: "alt",
  opt: "alt",
  ctrl: "ctrl",
  control: "ctrl",
};

// US ANSI virtual key codes (HIToolbox Events.h).
const KEY_CODES: Record<string, number> = {
  a: 0x00,
  s: 0x01,
  d: 0x02,
  f: 0x03,
  h: 0x04,
  g: 0x05,
  z: 0x06,
  x: 0x07,
  c: 0x08,
  v: 0x09,
  b: 0x0b,
  q: 0x0c,
  w: 0x0d,
  e: 0x0e,
  r: 0x0f,
  y: 0x10,
  t: 0x11,
  o: 0x1f,
  u: 0x20,
  i: 0x22,
  p: 0x23,
  l: 0x25,
  j: 0x26,
  k: 0x28,
  n: 0x2d,
  m: 0x2e,
  "1": 0x12,
  "2": 0x13,
  "3": 0x14,
  "4": 0x15,
  "5": 0x17,
  "6": 0x16,
  "7": 0x1a,
  "8": 0x1c,
  "9": 0x19,
  "0": 0x1d,
  "=": 0x18,
  "-": 0x1b,
  "]": 0x1e,
  "[": 0x21,
  "'": 0x27,
  ";": 0x29,
  "\\": 0x2a,
  ",": 0x2b,
  "/": 0x2c,
  ".": 0x2f,
  "`": 0x32,
  return: 0x24,
  enter: 0x24,
  tab: 0x30,
  space: 0x31,
  delete: 0x33,
  backspace: 0x33,
  escape: 0x35,
  esc: 0x35,
  forwarddelete: 0x75,
  home: 0x73,
  end: 0x77,
  pageup: 0x74,
  pagedown: 0x79,
  left: 0x7b,
  right: 0x7c,
  down: 0x7d,
  up: 0x7e,
  arrowleft: 0x7b,
  arrowright: 0x7c,
  arrowdown: 0x7d,
  arrowup: 0x7e,
  f1: 0x7a,
  f2: 0x78,
  f3: 0x63,
  f4: 0x76,
  f5: 0x60,
  f6: 0x61,
  f7: 0x62,
  f8: 0x64,
  f9: 0x65,
  f10: 0x6d,
  f11: 0x67,
  f12: 0x6f,
};

const RETURN_KEY = KEY_CODES.return!;
const TAB_KEY = KEY_CODES.tab!;

export interface KeyCombo {
  readonly modifiers: ReadonlyArray<ComputerModifier>;
  readonly keyCode: number;
}

export const parseKeyCombo = (keys: string): Result.Result<KeyCombo, string> => {
  const parts = keys.trim() === "+" ? ["+"] : keys.trim().split("+");
  if (parts.some((part) => part.trim() === "")) {
    return Result.fail(`"${keys}" is not a key combo. Write it like cmd+shift+t.`);
  }
  const modifiers: ComputerModifier[] = [];
  let keyCode: number | undefined;
  for (const [index, raw] of parts.entries()) {
    const part = raw.trim();
    const name = part.length === 1 ? part.toLowerCase() : part.toLowerCase().replace(/[\s_-]/g, "");
    const modifier = MODIFIER_NAMES[name];
    if (modifier !== undefined && index < parts.length - 1) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier);
      continue;
    }
    if (index < parts.length - 1) {
      return Result.fail(`"${part}" in "${keys}" is not a modifier. Use cmd, shift, alt or ctrl.`);
    }
    keyCode = modifier === undefined ? KEY_CODES[name] : MODIFIERS[modifier].keyCode;
    if (keyCode === undefined) {
      return Result.fail(
        `Unknown key "${part}". Use return, escape, tab, space, delete, forwarddelete, up, down, left, right, home, end, pageup, pagedown, f1 to f12, or one US keyboard character. Use the type action for text.`,
      );
    }
  }
  return Result.succeed({ modifiers, keyCode: keyCode! });
};

export type TypeStep = { readonly text: string } | { readonly keyCode: number };

// CGEventKeyboardSetUnicodeString carries at most 20 UTF-16 units per event.
const TYPE_CHUNK_LENGTH = 20;

/** Text as key events: chunks of whole code points, with Return and Tab as real key presses. */
export const typeSteps = (text: string): ReadonlyArray<TypeStep> => {
  const steps: TypeStep[] = [];
  let chunk = "";
  const flush = () => {
    if (chunk !== "") steps.push({ text: chunk });
    chunk = "";
  };
  for (const char of text.replaceAll("\r\n", "\n")) {
    if (char === "\n" || char === "\r" || char === "\t") {
      flush();
      steps.push({ keyCode: char === "\t" ? TAB_KEY : RETURN_KEY });
      continue;
    }
    if (chunk.length + char.length > TYPE_CHUNK_LENGTH) flush();
    chunk += char;
  }
  flush();
  return steps;
};

/** One posted event. `type`, `button` and `code` are CGEventType, CGMouseButton and CGKeyCode. */
export type InputEvent =
  | {
      readonly kind: "mouse";
      readonly type: number;
      readonly x: number;
      readonly y: number;
      readonly button: number;
      readonly clicks: number;
      readonly flags: number;
    }
  | { readonly kind: "key"; readonly code: number; readonly down: boolean; readonly flags: number }
  | { readonly kind: "scroll"; readonly lines: number; readonly columns: number }
  | { readonly kind: "wait"; readonly seconds: number };

const MOUSE_MOVED = 5;
const LEFT_DRAGGED = 6;
const BUTTONS = {
  left: { down: 1, up: 2, button: 0 },
  right: { down: 3, up: 4, button: 1 },
  middle: { down: 25, up: 26, button: 2 },
} as const;
const DRAG_STEPS = 12;
const MAX_SCROLL_LINES = 100;
// Chrome drops a button-up posted in the same instant as its button-down: the press lands (focus
// moves, a link starts dragging) but the click never fires. A short hold, like a finger's, fixes it.
export const CLICK_HOLD_SECONDS = 0.05;
// Between the pointer arriving and pressing, and between the presses of a double click.
export const CLICK_GAP_SECONDS = 0.03;

const flagsOf = (modifiers: ReadonlyArray<ComputerModifier>) =>
  modifiers.reduce((flags, modifier) => flags | MODIFIERS[modifier].flag, 0);

const holdModifiers = (modifiers: ReadonlyArray<ComputerModifier>): InputEvent[] => {
  let flags = 0;
  return modifiers.map((modifier) => {
    flags |= MODIFIERS[modifier].flag;
    return { kind: "key", code: MODIFIERS[modifier].keyCode, down: true, flags };
  });
};

const releaseModifiers = (modifiers: ReadonlyArray<ComputerModifier>): InputEvent[] => {
  let flags = flagsOf(modifiers);
  return modifiers.toReversed().map((modifier) => {
    flags &= ~MODIFIERS[modifier].flag;
    return { kind: "key", code: MODIFIERS[modifier].keyCode, down: false, flags };
  });
};

const unique = (modifiers: ReadonlyArray<ComputerModifier> | undefined) => [
  ...new Set(modifiers ?? []),
];

export type PlannedAction =
  | { readonly kind: "events"; readonly events: ReadonlyArray<InputEvent> }
  | { readonly kind: "type"; readonly steps: ReadonlyArray<TypeStep> };

/** The events an action posts, with screenshot pixels mapped to display points. */
export const planAction = (
  action: ComputerAction,
  display: DisplayPoints | DisplayFrame,
): Result.Result<PlannedAction, string> => {
  const size = screenshotSize(display);
  const originX = "x" in display ? display.x : 0;
  const originY = "y" in display ? display.y : 0;
  const point = (
    x: number | undefined,
    y: number | undefined,
    names: string,
  ): Result.Result<{ readonly x: number; readonly y: number }, string> => {
    if (x === undefined || y === undefined) {
      return Result.fail(`${action.action} needs ${names}.`);
    }
    if (x < 0 || y < 0 || x > size.width || y > size.height) {
      return Result.fail(
        `(${x}, ${y}) is outside the screenshot, which is ${size.width}x${size.height}. Take a new screenshot and use its pixels.`,
      );
    }
    return Result.succeed({
      x: originX + Math.min(display.width - 1, (x * display.width) / size.width),
      y: originY + Math.min(display.height - 1, (y * display.height) / size.height),
    });
  };
  const events = (list: ReadonlyArray<InputEvent>) =>
    Result.succeed<PlannedAction>({ kind: "events", events: list });
  const move = (at: { readonly x: number; readonly y: number }): InputEvent => ({
    kind: "mouse",
    type: MOUSE_MOVED,
    ...at,
    button: 0,
    clicks: 0,
    flags: 0,
  });

  switch (action.action) {
    case "move":
      return Result.flatMap(point(action.x, action.y, "x and y"), (at) => events([move(at)]));
    case "click": {
      const clickCount = action.clickCount ?? 1;
      if (!Number.isInteger(clickCount) || clickCount < 1 || clickCount > 3) {
        return Result.fail("clickCount is 1, 2 or 3.");
      }
      const button = BUTTONS[action.button ?? "left"];
      const modifiers = unique(action.modifiers);
      const flags = flagsOf(modifiers);
      return Result.flatMap(point(action.x, action.y, "x and y"), (at) => {
        const clicks: InputEvent[] = [];
        for (let count = 1; count <= clickCount; count++) {
          if (count > 1) clicks.push({ kind: "wait", seconds: CLICK_GAP_SECONDS });
          const press = (type: number): InputEvent => ({
            kind: "mouse",
            type,
            ...at,
            button: button.button,
            clicks: count,
            flags,
          });
          clicks.push(
            press(button.down),
            { kind: "wait", seconds: CLICK_HOLD_SECONDS },
            press(button.up),
          );
        }
        return events([
          move(at),
          { kind: "wait", seconds: CLICK_GAP_SECONDS },
          ...holdModifiers(modifiers),
          ...clicks,
          ...releaseModifiers(modifiers),
        ]);
      });
    }
    case "drag": {
      const modifiers = unique(action.modifiers);
      const flags = flagsOf(modifiers);
      return Result.flatMap(point(action.x, action.y, "x and y"), (from) =>
        Result.flatMap(point(action.toX, action.toY, "toX and toY"), (to) => {
          const path: InputEvent[] = [];
          for (let step = 1; step <= DRAG_STEPS; step++) {
            path.push(
              {
                kind: "mouse",
                type: LEFT_DRAGGED,
                x: from.x + ((to.x - from.x) * step) / DRAG_STEPS,
                y: from.y + ((to.y - from.y) * step) / DRAG_STEPS,
                button: 0,
                clicks: 0,
                flags,
              },
              { kind: "wait", seconds: 0.01 },
            );
          }
          return events([
            move(from),
            ...holdModifiers(modifiers),
            { kind: "mouse", type: BUTTONS.left.down, ...from, button: 0, clicks: 1, flags },
            { kind: "wait", seconds: 0.05 },
            ...path,
            { kind: "mouse", type: BUTTONS.left.up, ...to, button: 0, clicks: 1, flags },
            ...releaseModifiers(modifiers),
          ]);
        }),
      );
    }
    case "scroll": {
      const clamp = (value: number | undefined) =>
        Math.max(-MAX_SCROLL_LINES, Math.min(MAX_SCROLL_LINES, Math.round(value ?? 0)));
      // A positive CGEvent wheel delta scrolls up or left.
      const scroll: InputEvent = {
        kind: "scroll",
        lines: -clamp(action.deltaY),
        columns: -clamp(action.deltaX),
      };
      if (scroll.lines === 0 && scroll.columns === 0) {
        return Result.fail("scroll needs deltaY or deltaX of at least one line.");
      }
      if (action.x === undefined && action.y === undefined) return events([scroll]);
      return Result.flatMap(point(action.x, action.y, "both x and y, or neither"), (at) =>
        events([move(at), scroll]),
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
      return Result.succeed({ kind: "type", steps: typeSteps(text) });
    }
    case "key": {
      if (action.keys === undefined) return Result.fail("key needs keys, such as cmd+c.");
      return Result.flatMap(parseKeyCombo(action.keys), ({ modifiers, keyCode }) => {
        const held = modifiers.filter((modifier) => MODIFIERS[modifier].keyCode !== keyCode);
        const flags = flagsOf(held);
        return events([
          ...holdModifiers(held),
          { kind: "key", code: keyCode, down: true, flags },
          { kind: "key", code: keyCode, down: false, flags },
          ...releaseModifiers(held),
        ]);
      });
    }
    case "open":
      return Result.fail("open is not an input action.");
    case "wait":
      return Result.fail("wait is not an input action.");
  }
};

/**
 * Main display size in points, every display (main first, in global points with y down from the
 * main display's top, as CoreGraphics counts), lock and sleep state, the Accessibility grant, and
 * the front app.
 */
export const STATE_SCRIPT = `ObjC.import('CoreGraphics'); ObjC.import('AppKit'); ObjC.import('ApplicationServices');
const id = $.CGMainDisplayID();
const bounds = $.CGDisplayBounds(id);
let session = {};
try { session = ObjC.deepUnwrap(ObjC.castRefToObject($.CGSessionCopyCurrentDictionary())) || {}; } catch (e) {}
const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
const displays = [];
try {
  const screens = $.NSScreen.screens;
  const mainHeight = Number(screens.objectAtIndex(0).frame.size.height);
  for (let i = 0; i < Number(screens.count); i++) {
    const screen = screens.objectAtIndex(i);
    const f = screen.frame;
    displays.push({
      name: screen.localizedName && !screen.localizedName.isNil() ? screen.localizedName.js : 'Display ' + (i + 1),
      x: Number(f.origin.x), y: mainHeight - (Number(f.origin.y) + Number(f.size.height)),
      width: Number(f.size.width), height: Number(f.size.height),
    });
  }
} catch (e) {}
let userActive = false;
try { userActive = Number($.CGEventSourceSecondsSinceLastEventType(1, 0xffffffff)) < 8; } catch (e) {}
JSON.stringify({
  width: Number(bounds.size.width),
  height: Number(bounds.size.height),
  displays,
  userActive,
  locked: session.CGSSessionScreenIsLocked === true,
  onConsole: session.kCGSSessionOnConsoleKey !== false,
  asleep: Number($.CGDisplayIsAsleep(id)) !== 0,
  accessibility: $.AXIsProcessTrusted() === true,
  frontmostApp: app.isNil() ? null : app.localizedName.js,
  frontmostPid: app.isNil() ? null : Number(app.processIdentifier),
});`;

/** Shows macOS's own Accessibility prompt for PutmanCode, once. */
export const REQUEST_ACCESSIBILITY_SCRIPT = `ObjC.import('ApplicationServices');
$.AXIsProcessTrustedWithOptions($({ AXTrustedCheckOptionPrompt: true }));
'ok';`;

/** Lists PutmanCode under Screen Recording and shows macOS's prompt, once. Not in JXA's bridge. */
export const REQUEST_SCREEN_RECORDING_SCRIPT = `ObjC.bindFunction('CGRequestScreenCaptureAccess', ['bool', []]);
$.CGRequestScreenCaptureAccess();
'ok';`;

// JXA's CoreGraphics bridge takes structs such as CGPoint, but not the UniChar buffer that
// CGEventKeyboardSetUnicodeString reads, so typing binds the C functions itself instead.
const eventScript = (events: ReadonlyArray<InputEvent>) => `ObjC.import('CoreGraphics');
if (!stillInFront()) return 'front-changed';
for (const ev of ${JSON.stringify(events)}) {
  let event;
  if (ev.kind === 'wait') { delay(ev.seconds); continue; }
  if (ev.kind === 'mouse') {
    event = $.CGEventCreateMouseEvent(null, ev.type, $.CGPointMake(ev.x, ev.y), ev.button);
    if (ev.clicks > 0) $.CGEventSetIntegerValueField(event, 1, ev.clicks);
    if (ev.flags !== 0) $.CGEventSetFlags(event, ev.flags);
  } else if (ev.kind === 'key') {
    event = $.CGEventCreateKeyboardEvent(null, ev.code, ev.down);
    $.CGEventSetFlags(event, ev.flags);
  } else {
    event = $.CGEventCreateScrollWheelEvent2(null, 1, 2, ev.lines, ev.columns, 0);
  }
  $.CGEventPost(0, event);
}`;

/** Types the steps for the front app, or with `pid` posts them to that process alone. */
const typeEvents = (steps: ReadonlyArray<TypeStep>, pid?: number) => `ObjC.import('Foundation');
ObjC.bindFunction('CGEventCreateKeyboardEvent', ['void *', ['void *', 'unsigned short', 'bool']]);
ObjC.bindFunction('CGEventKeyboardSetUnicodeString', ['void', ['void *', 'unsigned long', 'void *']]);
ObjC.bindFunction('CGEventSetFlags', ['void', ['void *', 'unsigned long long']]);
${
  pid === undefined
    ? `ObjC.bindFunction('CGEventPost', ['void', ['unsigned int', 'void *']]);
function post(event) { $.CGEventPost(0, event); }`
    : `ObjC.bindFunction('CGEventPostToPid', ['void', ['int', 'void *']]);
function post(event) { $.CGEventPostToPid(${JSON.stringify(pid)}, event); }`
}
function press(code, text) {
  for (const down of [true, false]) {
    const event = $.CGEventCreateKeyboardEvent(null, code, down);
    $.CGEventSetFlags(event, 0);
    if (text !== undefined) {
      $.CGEventKeyboardSetUnicodeString(event, text.length, $(text).dataUsingEncoding($.NSUTF16LittleEndianStringEncoding).bytes);
    }
    post(event);
  }
}
for (const step of ${JSON.stringify(steps)}) {
  ${pid === undefined ? "if (!stillInFront()) return 'front-changed';" : ""}
  if ('keyCode' in step) press(step.keyCode); else press(0, step.text);
  delay(0.01);
}`;

export const backgroundTypeScript = (steps: ReadonlyArray<TypeStep>, pid: number) =>
  `${typeEvents(steps, pid)}
'ok';`;

// Check inside the posting process so focus changes during waits and long pastes stop input.
// Always finish a key-down/up pair or drag once started.
export const actionScript = (planned: PlannedAction, expectedPid: number) => `ObjC.import('AppKit');
function stillInFront() {
  const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  return !app.isNil() && Number(app.processIdentifier) === ${JSON.stringify(expectedPid)};
}
function runInput() {
  ${planned.kind === "type" ? typeEvents(planned.steps) : eventScript(planned.events)}
  return 'ok';
}
runInput();`;
