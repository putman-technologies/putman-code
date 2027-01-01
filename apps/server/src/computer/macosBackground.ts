import {
  type ComputerAction,
  type ComputerModifier,
  COMPUTER_TYPE_TEXT_MAX_LENGTH,
} from "@t3tools/contracts";
import * as Result from "effect/Result";

import {
  CLICK_GAP_SECONDS,
  CLICK_HOLD_SECONDS,
  parseKeyCombo,
  screenshotSize,
  typeSteps,
  type DisplayPoints,
  type TypeStep,
} from "./macosComputer.ts";

/**
 * Background mode on macOS: work in one app's front window while the user keeps the screen,
 * the pointer and the keyboard. The window is captured by id, so windows covering it don't show;
 * input goes through that app's accessibility objects where it can (pressing a button never moves
 * the pointer or activates the app) and otherwise as events posted to that app's process alone.
 */

/** One window as the window server lists it, in global points. */
export interface AppWindow {
  readonly id: number;
  readonly pid: number;
  readonly app: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly onscreen: boolean;
}

export interface WindowListing {
  readonly windows: ReadonlyArray<AppWindow>;
}

/** Apps with a normal window, by the names `app` takes, front-most window first. */
export const appsWithWindows = (listing: WindowListing): ReadonlyArray<string> =>
  [...new Set(listing.windows.map((window) => window.app))].toSorted((a, b) => a.localeCompare(b));

const fold = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/\.app$/, "");

/** The app's front window: one on the current Space first, as the user last left it. */
export const pickAppWindow = (
  listing: WindowListing,
  app: string,
): Result.Result<AppWindow, string> => {
  const mine = listing.windows.filter((window) => fold(window.app) === fold(app));
  const window = mine.find((candidate) => candidate.onscreen) ?? mine[0];
  if (window !== undefined) return Result.succeed(window);
  const apps = appsWithWindows(listing);
  return Result.fail(
    `${app} has no window open. Open it with action open and app "${app}", or pick one of these apps with a window: ${apps.join(", ") || "none"}.`,
  );
};

export const windowScreenshotSize = (window: AppWindow): DisplayPoints =>
  screenshotSize({ width: window.width, height: window.height });

export interface GlobalPoint {
  readonly x: number;
  readonly y: number;
}

/** A pixel in the window's screenshot as a global point, or why it is outside the window. */
export const windowPoint = (
  window: AppWindow,
  x: number | undefined,
  y: number | undefined,
  names: string,
  action: string,
): Result.Result<GlobalPoint, string> => {
  const size = windowScreenshotSize(window);
  if (x === undefined || y === undefined) return Result.fail(`${action} needs ${names}.`);
  if (x < 0 || y < 0 || x > size.width || y > size.height) {
    return Result.fail(
      `(${x}, ${y}) is outside the window's screenshot, which is ${size.width}x${size.height}. Take a new screenshot and use its pixels.`,
    );
  }
  return Result.succeed({
    x: window.x + Math.min(window.width - 1, (x * window.width) / size.width),
    y: window.y + Math.min(window.height - 1, (y * window.height) / size.height),
  });
};

const MOUSE = {
  left: { down: 1, up: 2, button: 0 },
  right: { down: 3, up: 4, button: 1 },
  middle: { down: 25, up: 26, button: 2 },
} as const;
const MOUSE_MOVED = 5;
const LEFT_DRAGGED = 6;
const MODIFIER_FLAGS = { cmd: 0x100000, shift: 0x20000, alt: 0x80000, ctrl: 0x40000 } as const;
const MAX_SCROLL_LINES = 100;
const DRAG_STEPS = 12;

/** One step the background script takes, in global points. */
export type BackgroundStep =
  /** Presses the accessibility object under the point, or clicks there by posting events. */
  | {
      readonly kind: "click";
      readonly x: number;
      readonly y: number;
      readonly button: number;
      readonly down: number;
      readonly up: number;
      readonly clicks: number;
      readonly flags: number;
      /** A plain single left click may be done as an accessibility press. */
      readonly pressable: boolean;
    }
  | {
      readonly kind: "mouse";
      readonly type: number;
      readonly x: number;
      readonly y: number;
      readonly button: number;
      readonly clicks: number;
      readonly flags: number;
    }
  | {
      readonly kind: "scroll";
      readonly x: number | null;
      readonly y: number | null;
      readonly lines: number;
      readonly columns: number;
    }
  | {
      readonly kind: "key";
      readonly code: number;
      readonly flags: number;
      /**
       * A modifier combo on one character. An app in the background ignores ⌘ combos as events,
       * so the script does cmd+a, c, x and v itself on the focused text, or presses the enabled
       * menu item with this shortcut.
       */
      readonly shortcut: MenuShortcut | null;
    }
  /** Inserted into the focused text field, or typed by posting key events. */
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "wait"; readonly seconds: number };

/** A menu item's shortcut as accessibility describes it: AXMenuItemCmdChar and CmdModifiers. */
export interface MenuShortcut {
  readonly char: string;
  readonly modifiers: number;
}

// AXMenuItemCmdModifiers: command is implied unless "no command" is set.
const MENU_SHIFT = 1;
const MENU_OPTION = 2;
const MENU_CONTROL = 4;
const MENU_NO_COMMAND = 8;

/** The menu shortcut for a combo such as cmd+shift+t, or null for a plain or named key. */
export const menuShortcut = (
  keys: string,
  modifiers: ReadonlyArray<ComputerModifier>,
): MenuShortcut | null => {
  const key = keys.trim().split("+").at(-1)?.trim() ?? "";
  if (modifiers.length === 0 || key.length !== 1) return null;
  return {
    char: key.toUpperCase(),
    modifiers:
      (modifiers.includes("shift") ? MENU_SHIFT : 0) |
      (modifiers.includes("alt") ? MENU_OPTION : 0) |
      (modifiers.includes("ctrl") ? MENU_CONTROL : 0) |
      (modifiers.includes("cmd") ? 0 : MENU_NO_COMMAND),
  };
};

const flagsOf = (modifiers: ComputerAction["modifiers"]) =>
  [...new Set(modifiers ?? [])].reduce((flags, modifier) => flags | MODIFIER_FLAGS[modifier], 0);

/** The steps for one action in `window`. `open` is not planned here. */
export const planBackgroundAction = (
  action: ComputerAction,
  window: AppWindow,
): Result.Result<ReadonlyArray<BackgroundStep>, string> => {
  const at = (x: number | undefined, y: number | undefined, names = "x and y") =>
    windowPoint(window, x, y, names, action.action);
  switch (action.action) {
    case "move":
      return Result.map(at(action.x, action.y), (point) => [
        { kind: "mouse", type: MOUSE_MOVED, ...point, button: 0, clicks: 0, flags: 0 },
      ]);
    case "click": {
      const clickCount = action.clickCount ?? 1;
      if (!Number.isInteger(clickCount) || clickCount < 1 || clickCount > 3) {
        return Result.fail("clickCount is 1, 2 or 3.");
      }
      const button = MOUSE[action.button ?? "left"];
      const flags = flagsOf(action.modifiers);
      return Result.map(at(action.x, action.y), (point) => [
        {
          kind: "click",
          ...point,
          button: button.button,
          down: button.down,
          up: button.up,
          clicks: clickCount,
          flags,
          pressable: clickCount === 1 && flags === 0 && action.button !== "right",
        },
      ]);
    }
    case "drag": {
      const flags = flagsOf(action.modifiers);
      return Result.flatMap(at(action.x, action.y), (from) =>
        Result.map(at(action.toX, action.toY, "toX and toY"), (to) => {
          const path: BackgroundStep[] = [];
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
          return [
            { kind: "mouse", type: MOUSE.left.down, ...from, button: 0, clicks: 1, flags },
            { kind: "wait", seconds: 0.05 },
            ...path,
            { kind: "mouse", type: MOUSE.left.up, ...to, button: 0, clicks: 1, flags },
          ];
        }),
      );
    }
    case "scroll": {
      const clamp = (value: number | undefined) =>
        Math.max(-MAX_SCROLL_LINES, Math.min(MAX_SCROLL_LINES, Math.round(value ?? 0)));
      // A positive CGEvent wheel delta scrolls up or left.
      const lines = -clamp(action.deltaY);
      const columns = -clamp(action.deltaX);
      if (lines === 0 && columns === 0) {
        return Result.fail("scroll needs deltaY or deltaX of at least one line.");
      }
      if (action.x === undefined && action.y === undefined) {
        // The middle of the window, so the wheel reaches it rather than whatever is under the pointer.
        return Result.succeed([
          {
            kind: "scroll",
            x: window.x + window.width / 2,
            y: window.y + window.height / 2,
            lines,
            columns,
          },
        ]);
      }
      return Result.map(at(action.x, action.y, "both x and y, or neither"), (point) => [
        { kind: "scroll", ...point, lines, columns },
      ]);
    }
    case "type": {
      const text = action.text ?? "";
      if (text === "") return Result.fail("type needs text.");
      if (text.length > COMPUTER_TYPE_TEXT_MAX_LENGTH) {
        return Result.fail(
          `type takes at most ${COMPUTER_TYPE_TEXT_MAX_LENGTH} characters at once. Split the text.`,
        );
      }
      return Result.succeed(
        typeSteps(text).map((step): BackgroundStep =>
          "text" in step
            ? { kind: "text", text: step.text }
            : { kind: "key", code: step.keyCode, flags: 0, shortcut: null },
        ),
      );
    }
    case "key": {
      if (action.keys === undefined) return Result.fail("key needs keys, such as cmd+c.");
      const keys = action.keys;
      return Result.map(parseKeyCombo(keys), ({ modifiers, keyCode }) => [
        {
          kind: "key",
          code: keyCode,
          flags: modifiers.reduce((flags, modifier) => flags | MODIFIER_FLAGS[modifier], 0),
          shortcut: menuShortcut(keys, modifiers),
        },
      ]);
    }
    case "open":
      return Result.fail("open is not an input action.");
    case "wait":
      return Result.fail("wait is not an input action.");
  }
};

/**
 * Lists normal windows on the current Space front to back, including covered ones: layer 0, big
 * enough to be a document, and not transparent. Minimized windows and other Spaces can't be
 * captured, so they are left out. Titles need Screen Recording; without it they are empty.
 */
export const WINDOWS_SCRIPT = `ObjC.import('CoreGraphics');
const raw = $.CGWindowListCopyWindowInfo(1 | 16, 0);
const list = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];
const windows = [];
for (const w of list) {
  const b = w.kCGWindowBounds || {};
  if (w.kCGWindowLayer !== 0 || !(b.Width >= 80 && b.Height >= 60)) continue;
  if (w.kCGWindowAlpha !== undefined && w.kCGWindowAlpha <= 0) continue;
  if (!w.kCGWindowOwnerName) continue;
  windows.push({
    id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, app: String(w.kCGWindowOwnerName),
    title: w.kCGWindowName ? String(w.kCGWindowName) : '',
    x: b.X, y: b.Y, width: b.Width, height: b.Height,
    onscreen: w.kCGWindowIsOnscreen === true || w.kCGWindowIsOnscreen === 1,
  });
}
JSON.stringify({ windows });`;

/** In a report's `done`: a ⌘ shortcut that could only be sent as events, which it may ignore. */
export const SHORTCUT_AS_EVENTS = "events:shortcut";

/** Told to the agent alongside the screenshot when a step was `SHORTCUT_AS_EVENTS`. */
export const SHORTCUT_AS_EVENTS_NOTE =
  "An app in the background ignores most ⌘ shortcuts. Background mode does cmd+a, c, x and v itself, on the focused text. This shortcut was sent as key events and may have done nothing: check the screenshot. If nothing changed, click the control that does it, or leave out app to use the whole screen, which brings the app forward.";

/** In a report's `done`: a click with no accessibility object to press, posted as mouse events. */
export const CLICK_AS_EVENTS = "events:click";

/** Told to the agent alongside the screenshot when a step was `CLICK_AS_EVENTS`. */
export const CLICK_AS_EVENTS_NOTE =
  "Nothing under that point could be pressed through accessibility, so the click was posted to the app as mouse events, which an app in the background often ignores: check the screenshot. If nothing changed, focus the control with a click and press space or return, or leave out app to use the whole screen.";

/** The notes for what a background script reported, if any. */
export const backgroundNotes = (report: BackgroundReport): ReadonlyArray<string> => [
  ...(report.done.includes(SHORTCUT_AS_EVENTS) ? [SHORTCUT_AS_EVENTS_NOTE] : []),
  ...(report.done.includes(CLICK_AS_EVENTS) ? [CLICK_AS_EVENTS_NOTE] : []),
];

/**
 * What `backgroundScript` did: how each step went and, when the focused element took no inserted
 * text, the step to go on typing from with `backgroundTypeScript` (JXA can't send text in this script).
 */
export interface BackgroundReport {
  readonly done: ReadonlyArray<string>;
  readonly typeFrom?: number;
}

/** The steps left to type from `from`, for `backgroundTypeScript`. A typed action holds only text and keys. */
export const remainingTypeSteps = (
  steps: ReadonlyArray<BackgroundStep>,
  from: number,
): ReadonlyArray<TypeStep> =>
  steps.slice(from).flatMap((step): TypeStep[] => {
    if (step.kind === "text") return [{ text: step.text }];
    if (step.kind === "key") return [{ keyCode: step.code }];
    return [];
  });

/**
 * Posts the steps to one process, accessibility first: AXPress or focus for a plain click, the
 * focused field's selection for text, the focused text and clipboard for cmd+a, c, x and v, an
 * enabled menu item for other ⌘ shortcuts. The AX functions are bound by hand: imported through
 * ApplicationServices, JXA hands back their out values as untyped refs it cannot read.
 */
export const backgroundScript = (
  pid: number,
  steps: ReadonlyArray<BackgroundStep>,
) => `ObjC.import('CoreGraphics'); ObjC.import('Foundation'); ObjC.import('AppKit');
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id *']]);
ObjC.bindFunction('AXUIElementCopyElementAtPosition', ['int', ['id', 'float', 'float', 'id *']]);
ObjC.bindFunction('AXUIElementCopyActionNames', ['int', ['id', 'id *']]);
ObjC.bindFunction('AXUIElementIsAttributeSettable', ['int', ['id', 'id', 'bool *']]);
ObjC.bindFunction('AXUIElementSetAttributeValue', ['int', ['id', 'id', 'id']]);
ObjC.bindFunction('AXUIElementPerformAction', ['int', ['id', 'id']]);
ObjC.bindFunction('AXValueCreate', ['id', ['int', 'void *']]);
const pid = ${JSON.stringify(pid)};
const app = $.AXUIElementCreateApplication(pid);
function attr(el, name) {
  const out = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(name), out) !== 0) return null;
  return out[0];
}
function str(el, name) {
  const value = attr(el, name);
  if (value === null || value === undefined) return '';
  try { const plain = ObjC.unwrap(value); return typeof plain === 'string' ? plain : ''; } catch (e) { return ''; }
}
function actions(el) {
  const out = Ref();
  if ($.AXUIElementCopyActionNames(el, out) !== 0) return [];
  try { return ObjC.deepUnwrap(out[0]) || []; } catch (e) { return []; }
}
function settable(el, name) {
  const out = Ref();
  return $.AXUIElementIsAttributeSettable(el, $(name), out) === 0 && !!out[0];
}
const TEXT_ROLES = ['AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox'];
function axClick(x, y) {
  const out = Ref();
  if ($.AXUIElementCopyElementAtPosition(app, x, y, out) !== 0) return null;
  let el = out[0];
  for (let depth = 0; el && depth < 6; depth++) {
    const role = str(el, 'AXRole');
    if (TEXT_ROLES.includes(role) && settable(el, 'AXFocused')) {
      return $.AXUIElementSetAttributeValue(el, $('AXFocused'), $.NSNumber.numberWithBool(true)) === 0 ? 'ax-focus:' + role : null;
    }
    if (actions(el).includes('AXPress')) {
      return $.AXUIElementPerformAction(el, $('AXPress')) === 0 ? 'ax-press:' + role : null;
    }
    el = attr(el, 'AXParent');
  }
  return null;
}
function axInsert(text) {
  const focused = attr(app, 'AXFocusedUIElement');
  if (!focused || !settable(focused, 'AXSelectedText')) return null;
  return $.AXUIElementSetAttributeValue(focused, $('AXSelectedText'), $(text)) === 0 ? 'ax-insert' : null;
}
function unwrap(value) {
  if (value === null || value === undefined) return null;
  try { return ObjC.unwrap(value); } catch (e) { return null; }
}
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    out += BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63] +
      (i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? BASE64[n & 63] : '=');
  }
  return out;
}
// A CFRange for AXValueCreate is two little-endian 64-bit integers. JXA can only hand raw struct
// memory over as an NSData's bytes, and the NSData is built from base64.
function setRange(el, location, length) {
  const bytes = [];
  for (const value of [location, length]) {
    let rest = value;
    for (let i = 0; i < 8; i++) { bytes.push(rest % 256); rest = Math.floor(rest / 256); }
  }
  const data = $.NSData.alloc.initWithBase64EncodedStringOptions($(base64(bytes)), 0);
  const range = data && !data.isNil() ? $.AXValueCreate(4, data.bytes) : null;
  return !!range && $.AXUIElementSetAttributeValue(el, $('AXSelectedTextRange'), range) === 0;
}
const PLAIN_TEXT = 'public.utf8-plain-text';
// cmd+a, c, x and v on the focused text, since a background app ignores them as events.
function editShortcut(char) {
  const focused = attr(app, 'AXFocusedUIElement');
  if (!focused) return null;
  if (char === 'A') {
    return settable(focused, 'AXSelectedTextRange') && setRange(focused, 0, str(focused, 'AXValue').length) ? 'ax-select-all' : null;
  }
  const board = $.NSPasteboard.generalPasteboard;
  if (char === 'V') {
    const text = board.stringForType($(PLAIN_TEXT));
    if (!text || text.isNil() || !settable(focused, 'AXSelectedText')) return null;
    return $.AXUIElementSetAttributeValue(focused, $('AXSelectedText'), text) === 0 ? 'ax-paste' : null;
  }
  if (char !== 'C' && char !== 'X') return null;
  const selected = str(focused, 'AXSelectedText');
  if (selected === '' || (char === 'X' && !settable(focused, 'AXSelectedText'))) return null;
  board.clearContents;
  board.setStringForType($(selected), $(PLAIN_TEXT));
  if (char === 'C') return 'ax-copy';
  return $.AXUIElementSetAttributeValue(focused, $('AXSelectedText'), $('')) === 0 ? 'ax-cut' : null;
}
function pressMenuShortcut(shortcut) {
  const bar = attr(app, 'AXMenuBar');
  let visited = 0;
  function find(el, depth) {
    const children = depth > 5 ? null : attr(el, 'AXChildren');
    if (!children) return null;
    for (let i = 0; i < children.count && visited < 3000; i++) {
      visited++;
      const item = children.objectAtIndex(i);
      if (str(item, 'AXMenuItemCmdChar').toUpperCase() === shortcut.char &&
          (unwrap(attr(item, 'AXMenuItemCmdModifiers')) || 0) === shortcut.modifiers &&
          unwrap(attr(item, 'AXEnabled')) === true) return item;
      const found = find(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const item = bar ? find(bar, 0) : null;
  return item && $.AXUIElementPerformAction(item, $('AXPress')) === 0 ? 'ax-menu:' + str(item, 'AXTitle') : null;
}
function post(event) { $.CGEventPostToPid(pid, event); }
function mouse(type, x, y, button, clicks, flags) {
  const event = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), button);
  if (clicks > 0) $.CGEventSetIntegerValueField(event, 1, clicks);
  $.CGEventSetFlags(event, flags);
  post(event);
}
function key(code, down, flags) {
  const event = $.CGEventCreateKeyboardEvent(null, code, down);
  $.CGEventSetFlags(event, flags);
  post(event);
}
const done = [];
const steps = ${JSON.stringify(steps)};
let typeFrom;
for (let index = 0; index < steps.length; index++) {
  const step = steps[index];
  if (step.kind === 'wait') { delay(step.seconds); continue; }
  if (step.kind === 'click') {
    const pressed = step.pressable ? axClick(step.x, step.y) : null;
    if (pressed) { done.push(pressed); continue; }
    for (let count = 1; count <= step.clicks; count++) {
      if (count > 1) delay(${CLICK_GAP_SECONDS});
      mouse(step.down, step.x, step.y, step.button, count, step.flags);
      delay(${CLICK_HOLD_SECONDS});
      mouse(step.up, step.x, step.y, step.button, count, step.flags);
    }
    done.push(${JSON.stringify(CLICK_AS_EVENTS)});
  } else if (step.kind === 'mouse') {
    mouse(step.type, step.x, step.y, step.button, step.clicks, step.flags);
    done.push('events:mouse');
  } else if (step.kind === 'scroll') {
    const event = $.CGEventCreateScrollWheelEvent2(null, 1, 2, step.lines, step.columns, 0);
    if (step.x !== null) $.CGEventSetLocation(event, $.CGPointMake(step.x, step.y));
    post(event);
    done.push('events:scroll');
  } else if (step.kind === 'key') {
    const shortcut = step.shortcut;
    const viaAccessibility = shortcut === null ? null
      : (shortcut.modifiers === 0 && editShortcut(shortcut.char)) || pressMenuShortcut(shortcut);
    if (viaAccessibility) { done.push(viaAccessibility); continue; }
    key(step.code, true, step.flags);
    key(step.code, false, step.flags);
    done.push(shortcut !== null && (shortcut.modifiers & ${MENU_NO_COMMAND}) === 0 ? ${JSON.stringify(SHORTCUT_AS_EVENTS)} : 'events:key');
  } else if (step.kind === 'text') {
    const inserted = axInsert(step.text);
    if (!inserted) { typeFrom = index; break; }
    done.push(inserted);
  }
  delay(0.01);
}
JSON.stringify(typeFrom === undefined ? { done } : { done, typeFrom });`;
