import * as NodeVM from "node:vm";

import { describe, expect, it } from "@effect/vitest";
import type { ComputerAction } from "@t3tools/contracts";
import * as Result from "effect/Result";

import {
  type AppWindow,
  appsWithWindows,
  backgroundScript,
  type BackgroundStep,
  menuShortcut,
  pickAppWindow,
  planBackgroundAction,
  remainingTypeSteps,
  backgroundNotes,
  CLICK_AS_EVENTS,
  CLICK_AS_EVENTS_NOTE,
  SHORTCUT_AS_EVENTS,
  SHORTCUT_AS_EVENTS_NOTE,
  windowPoint,
  windowScreenshotSize,
} from "./macosBackground.ts";
import { CLICK_HOLD_SECONDS, typeScript } from "./macosComputer.ts";

// A Safari window on a second display to the right, bigger than one screenshot.
const safari: AppWindow = {
  id: 4021,
  pid: 812,
  app: "Safari",
  title: "Start Page",
  x: 1728,
  y: 25,
  width: 1600,
  height: 1000,
  onscreen: true,
};
const notes: AppWindow = { ...safari, id: 77, pid: 90, app: "Notes", title: "", x: 0, y: 0 };
const listing = {
  windows: [
    notes,
    { ...safari, id: 4022, title: "Hidden tab", onscreen: false },
    safari,
    { ...notes, id: 78, app: "Finder", title: "Downloads" },
  ],
};

const steps = (action: ComputerAction, window: AppWindow = safari) => {
  const planned = planBackgroundAction(action, window);
  if (Result.isFailure(planned)) throw new Error(planned.failure);
  return planned.success;
};

const refusal = (action: ComputerAction) => {
  const planned = planBackgroundAction(action, safari);
  return Result.isFailure(planned) ? planned.failure : undefined;
};

describe("pickAppWindow", () => {
  it("takes the app's front window on the current Space, by any case and with .app", () => {
    for (const name of ["Safari", "safari", " Safari.app "]) {
      expect(pickAppWindow(listing, name)).toEqual(Result.succeed(safari));
    }
  });

  it("falls back to a window off screen when the app has no other", () => {
    const hidden = { ...safari, onscreen: false };
    expect(pickAppWindow({ windows: [hidden] }, "Safari")).toEqual(Result.succeed(hidden));
  });

  it("names the apps with a window when the app has none", () => {
    const missing = pickAppWindow(listing, "Mail");
    expect(Result.isFailure(missing) && missing.failure).toBe(
      'Mail has no window open. Open it with action open and app "Mail", or pick one of these apps with a window: Finder, Notes, Safari.',
    );
  });

  it("lists each app once, sorted", () => {
    expect(appsWithWindows(listing)).toEqual(["Finder", "Notes", "Safari"]);
  });
});

describe("windowPoint", () => {
  it("maps a screenshot pixel to a global point inside the window", () => {
    expect(windowScreenshotSize(safari)).toEqual({ width: 1280, height: 800 });
    expect(windowPoint(safari, 640, 400, "x and y", "click")).toEqual(
      Result.succeed({ x: 1728 + 800, y: 25 + 500 }),
    );
    // The far edge stays on the window's last point.
    expect(windowPoint(safari, 1280, 800, "x and y", "click")).toEqual(
      Result.succeed({ x: 1728 + 1599, y: 25 + 999 }),
    );
  });

  it("refuses pixels outside the window's screenshot, and missing ones", () => {
    expect(windowPoint(safari, 1281, 10, "x and y", "click")).toEqual(
      Result.fail(
        "(1281, 10) is outside the window's screenshot, which is 1280x800. Take a new screenshot and use its pixels.",
      ),
    );
    expect(windowPoint(safari, undefined, 10, "x and y", "click")).toEqual(
      Result.fail("click needs x and y."),
    );
  });
});

describe("planBackgroundAction", () => {
  it("lets a plain left click be an accessibility press, and nothing else", () => {
    expect(steps({ action: "click", x: 640, y: 400 })).toEqual([
      {
        kind: "click",
        x: 2528,
        y: 525,
        button: 0,
        down: 1,
        up: 2,
        clicks: 1,
        flags: 0,
        pressable: true,
      },
    ]);
    const pressable = (action: ComputerAction) =>
      (steps(action)[0] as Extract<BackgroundStep, { kind: "click" }>).pressable;
    expect(pressable({ action: "click", x: 1, y: 1, clickCount: 2 })).toBe(false);
    expect(pressable({ action: "click", x: 1, y: 1, button: "right" })).toBe(false);
    expect(pressable({ action: "click", x: 1, y: 1, modifiers: ["cmd"] })).toBe(false);
  });

  it("scrolls the middle of the window unless given a point", () => {
    expect(steps({ action: "scroll", deltaY: 3 })).toEqual([
      { kind: "scroll", x: 1728 + 800, y: 25 + 500, lines: -3, columns: -0 },
    ]);
    expect(refusal({ action: "scroll", deltaY: 3, x: 5 })).toBe(
      "scroll needs both x and y, or neither.",
    );
  });

  it("drags with the button held across the path", () => {
    const drag = steps({ action: "drag", x: 0, y: 0, toX: 1280, toY: 800 });
    expect(drag[0]).toMatchObject({ kind: "mouse", type: 1, x: 1728, y: 25 });
    expect(drag.at(-1)).toMatchObject({ kind: "mouse", type: 2, x: 1728 + 1599, y: 25 + 999 });
    expect(drag.filter((step) => step.kind === "mouse" && step.type === 6)).toHaveLength(12);
  });

  it("types text in chunks with Return as a key", () => {
    expect(steps({ action: "type", text: "hi\nthere" })).toEqual([
      { kind: "text", text: "hi" },
      { kind: "key", code: 36, flags: 0, shortcut: null },
      { kind: "text", text: "there" },
    ]);
  });

  it("presses key combos with their modifier flags", () => {
    expect(steps({ action: "key", keys: "cmd+shift+t" })).toEqual([
      { kind: "key", code: 17, flags: 0x100000 | 0x20000, shortcut: { char: "T", modifiers: 1 } },
    ]);
  });

  it("describes combos on one character as menu shortcuts, and nothing else", () => {
    expect(menuShortcut("cmd+a", ["cmd"])).toEqual({ char: "A", modifiers: 0 });
    expect(menuShortcut("cmd+alt+ctrl+,", ["cmd", "alt", "ctrl"])).toEqual({
      char: ",",
      modifiers: 2 | 4,
    });
    expect(menuShortcut("ctrl+c", ["ctrl"])).toEqual({ char: "C", modifiers: 4 | 8 });
    expect(menuShortcut("cmd+return", ["cmd"])).toBeNull();
    expect(menuShortcut("a", [])).toBeNull();
  });

  it("does not plan open, which is not input", () => {
    expect(refusal({ action: "open", url: "https://example.com" })).toBe(
      "open is not an input action.",
    );
  });
});

describe("remainingTypeSteps", () => {
  it("types what accessibility could not insert, from that step on", () => {
    const typed = steps({ action: "type", text: "hi\nthere" });
    expect(remainingTypeSteps(typed, 1)).toEqual([{ keyCode: 36 }, { text: "there" }]);
  });
});

describe("backgroundScript", () => {
  it("posts only to the app's process, and never to the session", () => {
    const script = backgroundScript(812, steps({ action: "click", x: 640, y: 400 }));
    expect(script).toContain("const pid = 812;");
    expect(script).toContain("$.CGEventPostToPid(pid, event)");
    expect(script).not.toMatch(/CGEventPost\(/);
    // Nothing brings the app forward.
    expect(script).not.toMatch(/activate|SetFrontProcess/);
  });

  it("binds the accessibility functions with object types instead of importing them", () => {
    const script = backgroundScript(812, steps({ action: "click", x: 640, y: 400 }));
    expect(script).toContain(
      "ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id *']]);",
    );
    expect(script).not.toContain("ObjC.import('ApplicationServices')");
  });

  it("holds the steps as data, so text can't escape into the script", () => {
    const script = backgroundScript(812, steps({ action: "type", text: "'); evil(); ('" }));
    expect(script).toContain(JSON.stringify([{ kind: "text", text: "'); evil(); ('" }]));
  });
});

interface Wrapped {
  readonly plain: string;
  readonly isNil: () => boolean;
}

/**
 * Runs a background script against a stand-in for JXA's bridge: an app whose focused element is
 * one text field, the clipboard, and the key codes posted to the app. It has no menu bar.
 */
const runKey = (
  keys: string,
  field: { readonly value: string; readonly selected: string },
  clipboard: string | null = null,
) => {
  const wrap = (plain: string): Wrapped => ({ plain, isNil: () => false });
  const nil: Wrapped = { plain: "", isNil: () => true };
  const board: { text: string | null } = { text: clipboard };
  const set: Array<readonly [string, unknown]> = [];
  const posted: number[] = [];
  const focused = { role: "AXTextArea" };
  const fieldAttributes: Record<string, string> = {
    AXValue: field.value,
    AXSelectedText: field.selected,
  };
  const bridge = Object.assign((plain: string) => wrap(plain), {
    AXUIElementCreateApplication: () => ({ role: "AXApplication" }),
    AXUIElementCopyAttributeValue: (el: unknown, attribute: Wrapped, out: unknown[]) => {
      const value =
        el === focused
          ? fieldAttributes[attribute.plain]
          : attribute.plain === "AXFocusedUIElement"
            ? focused
            : undefined;
      if (value === undefined) return -25212;
      out[0] = typeof value === "string" ? wrap(value) : value;
      return 0;
    },
    AXUIElementIsAttributeSettable: (_el: unknown, _attribute: Wrapped, out: unknown[]) => {
      out[0] = true;
      return 0;
    },
    AXUIElementSetAttributeValue: (_el: unknown, attribute: Wrapped, value: unknown) => {
      set.push([attribute.plain, value]);
      return 0;
    },
    AXValueCreate: (type: number, bytes: ReadonlyArray<number>) => ({ type, bytes }),
    NSData: {
      alloc: {
        initWithBase64EncodedStringOptions: (text: Wrapped) => ({
          bytes: [...Buffer.from(text.plain, "base64")],
          isNil: () => false,
        }),
      },
    },
    NSPasteboard: {
      generalPasteboard: {
        get clearContents(): number {
          board.text = null;
          return 0;
        },
        setStringForType: (text: Wrapped): boolean => {
          board.text = text.plain;
          return true;
        },
        stringForType: (): Wrapped => (board.text === null ? nil : wrap(board.text)),
      },
    },
    CGEventCreateKeyboardEvent: (_source: null, code: number) => ({ code }),
    CGEventSetFlags: () => undefined,
    CGEventPostToPid: (_pid: number, event: { readonly code: number }) => posted.push(event.code),
  });
  const ObjC = {
    import: () => undefined,
    bindFunction: () => undefined,
    unwrap: (value: unknown) =>
      typeof value === "object" && value !== null && "plain" in value ? value.plain : value,
    deepUnwrap: (value: unknown) => value,
  };
  const output: unknown = NodeVM.runInNewContext(
    backgroundScript(812, steps({ action: "key", keys })),
    { $: bridge, ObjC, Ref: () => [], delay: () => undefined },
  );
  return { report: JSON.parse(String(output)), set, posted, clipboard: board.text };
};

describe("background ⌘ shortcuts", () => {
  const field = { value: `${"x".repeat(300)}🎉`, selected: "xx" };

  it("selects all of the focused text as a CFRange, counted in UTF-16 units", () => {
    const run = runKey("cmd+a", field);
    expect(run.report).toEqual({ done: ["ax-select-all"] });
    // {location 0, length 302}, as two little-endian 64-bit integers.
    expect(run.set).toEqual([
      [
        "AXSelectedTextRange",
        { type: 4, bytes: [0, 0, 0, 0, 0, 0, 0, 0, 46, 1, 0, 0, 0, 0, 0, 0] },
      ],
    ]);
    expect(run.posted).toEqual([]);
  });

  it("copies, cuts and pastes the selection through the clipboard", () => {
    const copied = runKey("cmd+c", field, "before");
    expect(copied.report).toEqual({ done: ["ax-copy"] });
    expect(copied.clipboard).toBe("xx");
    expect(copied.set).toEqual([]);

    const cut = runKey("cmd+x", field);
    expect(cut.report).toEqual({ done: ["ax-cut"] });
    expect(cut.clipboard).toBe("xx");
    expect(cut.set.map(([name, value]) => [name, (value as Wrapped).plain])).toEqual([
      ["AXSelectedText", ""],
    ]);

    const pasted = runKey("cmd+v", field, "from the clipboard");
    expect(pasted.report).toEqual({ done: ["ax-paste"] });
    expect(pasted.set.map(([name, value]) => [name, (value as Wrapped).plain])).toEqual([
      ["AXSelectedText", "from the clipboard"],
    ]);
  });

  it("sends other ⌘ shortcuts as events and says so, but not combos without ⌘", () => {
    const find = runKey("cmd+f", field);
    expect(find.report).toEqual({ done: [SHORTCUT_AS_EVENTS] });
    expect(find.posted).toEqual([3, 3]);
    // Nothing selected, so there is nothing to copy.
    expect(runKey("cmd+c", { ...field, selected: "" }, "kept").report).toEqual({
      done: [SHORTCUT_AS_EVENTS],
    });
    expect(runKey("ctrl+a", field).report).toEqual({ done: ["events:key"] });
  });
});

/**
 * Runs a background click against a stand-in for JXA's bridge: the element under the point has
 * the given actions and no parent, and the mouse events and pauses are recorded in order.
 */
const runClick = (elementActions: ReadonlyArray<string>) => {
  const wrap = (plain: string) => ({ plain, isNil: () => false });
  const element = { role: "AXGroup" };
  const timeline: Array<string> = [];
  const bridge = Object.assign((plain: string) => wrap(plain), {
    AXUIElementCreateApplication: () => ({ role: "AXApplication" }),
    AXUIElementCopyElementAtPosition: (_app: unknown, _x: number, _y: number, out: unknown[]) => {
      out[0] = element;
      return 0;
    },
    AXUIElementCopyAttributeValue: (
      el: unknown,
      attribute: { readonly plain: string },
      out: unknown[],
    ) => {
      if (el !== element || attribute.plain !== "AXRole") return -25212;
      out[0] = wrap(element.role);
      return 0;
    },
    AXUIElementCopyActionNames: (_el: unknown, out: unknown[]) => {
      out[0] = elementActions;
      return 0;
    },
    AXUIElementIsAttributeSettable: (_el: unknown, _attribute: unknown, out: unknown[]) => {
      out[0] = false;
      return 0;
    },
    AXUIElementPerformAction: (_el: unknown, action: { readonly plain: string }) => {
      timeline.push(`ax:${action.plain}`);
      return 0;
    },
    CGPointMake: (x: number, y: number) => ({ x, y }),
    CGEventCreateMouseEvent: (_source: null, type: number) => ({ type }),
    CGEventSetIntegerValueField: () => undefined,
    CGEventSetFlags: () => undefined,
    CGEventPostToPid: (_pid: number, event: { readonly type: number }) =>
      timeline.push(`mouse:${event.type}`),
  });
  const ObjC = {
    import: () => undefined,
    bindFunction: () => undefined,
    unwrap: (value: unknown) =>
      typeof value === "object" && value !== null && "plain" in value ? value.plain : value,
    deepUnwrap: (value: unknown) => value,
  };
  const output: unknown = NodeVM.runInNewContext(
    backgroundScript(812, steps({ action: "click", x: 640, y: 400 })),
    {
      $: bridge,
      ObjC,
      Ref: () => [],
      delay: (seconds: number) => timeline.push(`wait:${seconds}`),
    },
  );
  return { report: JSON.parse(String(output)), timeline };
};

describe("background clicks", () => {
  it("presses the element when accessibility offers AXPress, without posting events", () => {
    const run = runClick(["AXShowMenu", "AXPress"]);
    expect(run.report).toEqual({ done: ["ax-press:AXGroup"] });
    expect(run.timeline).toEqual(["ax:AXPress"]);
  });

  // Web pages often draw controls as plain elements with no press action, as App Store Connect does.
  it("otherwise posts the press with a short hold, and says it was only events", () => {
    const run = runClick(["AXShowMenu"]);
    expect(run.report).toEqual({ done: [CLICK_AS_EVENTS] });
    expect(run.timeline.slice(0, 3)).toEqual(["mouse:1", `wait:${CLICK_HOLD_SECONDS}`, "mouse:2"]);
    expect(backgroundNotes(run.report)).toEqual([CLICK_AS_EVENTS_NOTE]);
  });

  it("adds no note when every step went through accessibility", () => {
    expect(backgroundNotes({ done: ["ax-press:AXButton", "ax-insert"] })).toEqual([]);
    expect(backgroundNotes({ done: [SHORTCUT_AS_EVENTS, CLICK_AS_EVENTS] })).toEqual([
      SHORTCUT_AS_EVENTS_NOTE,
      CLICK_AS_EVENTS_NOTE,
    ]);
  });
});

describe("typeScript to one process", () => {
  it("posts to the pid instead of the session", () => {
    const script = typeScript([{ text: "hi" }], 812);
    expect(script).toContain("$.CGEventPostToPid(812, event)");
    expect(script).not.toContain("$.CGEventPost(0");
    expect(typeScript([{ text: "hi" }])).toContain("$.CGEventPost(0, event)");
    expect(typeScript([{ text: "hi" }])).not.toContain("CGEventPostToPid");
  });
});
