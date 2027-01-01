import * as NodeVM from "node:vm";

import { describe, expect, it } from "@effect/vitest";
import type { ComputerAction } from "@t3tools/contracts";
import * as Result from "effect/Result";

import {
  actionScript,
  CLICK_GAP_SECONDS,
  CLICK_HOLD_SECONDS,
  parseKeyCombo,
  planAction,
  screenshotSize,
  typeSteps,
} from "./macosComputer.ts";

// A 16-inch MacBook Pro's built-in display at its default scale, in points.
const display = { width: 1728, height: 1117 };

const events = (action: ComputerAction) => {
  const planned = planAction(action, display);
  if (Result.isFailure(planned)) throw new Error(planned.failure);
  if (planned.success.kind !== "events") throw new Error("expected events");
  return planned.success.events;
};

const refusal = (action: ComputerAction) => {
  const planned = planAction(action, display);
  return Result.isFailure(planned) ? planned.failure : undefined;
};

describe("screenshotSize", () => {
  it.each([
    [display, { width: 1238, height: 800 }],
    [
      { width: 3008, height: 1692 },
      { width: 1280, height: 720 },
    ],
    // Never upscaled, so a pixel is never smaller than a point.
    [
      { width: 1024, height: 768 },
      { width: 1024, height: 768 },
    ],
  ])("fits %o in 1280x800 as %o", (points, size) => {
    expect(screenshotSize(points)).toEqual(size);
  });
});

describe("parseKeyCombo", () => {
  it.each([
    ["cmd+shift+t", ["cmd", "shift"], 0x11],
    ["Command+T", ["cmd"], 0x11],
    ["ctrl + c", ["ctrl"], 0x08],
    ["Return", [], 0x24],
    ["page_down", [], 0x79],
    ["option+left", ["alt"], 0x7b],
    ["cmd+=", ["cmd"], 0x18],
    ["shift", [], 0x38],
  ])("reads %s", (keys, modifiers, keyCode) => {
    expect(parseKeyCombo(keys)).toEqual(Result.succeed({ modifiers, keyCode }));
  });

  it.each([
    ["cmd+", /not a key combo/],
    ["x+y", /"x" in "x\+y" is not a modifier/],
    ["hyper", /Unknown key "hyper"/],
    ["é", /Use the type action for text/],
  ])("refuses %s", (keys, message) => {
    const parsed = parseKeyCombo(keys);
    expect(Result.isFailure(parsed) && parsed.failure).toMatch(message);
  });
});

describe("foreground input", () => {
  it("stops typing between chunks when focus changes and refuses the next click", () => {
    let pid = 812;
    const posted: boolean[] = [];
    const context = {
      ObjC: { import() {}, bindFunction() {} },
      $: Object.assign(() => ({ dataUsingEncoding: () => ({ bytes: [] }) }), {
        NSWorkspace: {
          sharedWorkspace: {
            get frontmostApplication() {
              return { isNil: () => false, processIdentifier: pid };
            },
          },
        },
        CGEventCreateKeyboardEvent: (_source: unknown, _code: number, down: boolean) => down,
        CGEventSetFlags() {},
        CGEventKeyboardSetUnicodeString() {},
        CGEventPost: (_tap: number, down: boolean) => posted.push(down),
      }),
      delay: () => {
        pid = 920;
      },
    };
    const run = (action: ComputerAction) => {
      const planned = planAction(action, display);
      if (Result.isFailure(planned)) throw new Error(planned.failure);
      return NodeVM.runInNewContext(actionScript(planned.success, 812), context);
    };
    expect(run({ action: "type", text: "a".repeat(40) })).toBe("front-changed");
    expect(posted).toEqual([true, false]);
    expect(run({ action: "click", x: 1, y: 1 })).toBe("front-changed");
  });
});

describe("typeSteps", () => {
  it("presses Return and Tab as keys and keeps text between them", () => {
    expect(typeSteps("a\r\nb\tc")).toEqual([
      { text: "a" },
      { keyCode: 0x24 },
      { text: "b" },
      { keyCode: 0x30 },
      { text: "c" },
    ]);
  });

  it("sends at most 20 UTF-16 units per event without splitting a character", () => {
    const steps = typeSteps("👍".repeat(15));
    expect(steps).toEqual([{ text: "👍".repeat(10) }, { text: "👍".repeat(5) }]);
  });
});

describe("planAction", () => {
  it("maps screenshot pixels to display points", () => {
    expect(events({ action: "move", x: 619, y: 400 })).toEqual([
      { kind: "mouse", type: 5, x: 864, y: 558.5, button: 0, clicks: 0, flags: 0 },
    ]);
  });

  it("double-clicks with rising click counts while a modifier is held", () => {
    const planned = events({ action: "click", x: 0, y: 0, clickCount: 2, modifiers: ["cmd"] });
    expect(planned.map((event) => [event.kind, "type" in event ? event.type : event])).toEqual([
      ["mouse", 5],
      ["wait", { kind: "wait", seconds: CLICK_GAP_SECONDS }],
      ["key", { kind: "key", code: 0x37, down: true, flags: 0x100000 }],
      ["mouse", 1],
      ["wait", { kind: "wait", seconds: CLICK_HOLD_SECONDS }],
      ["mouse", 2],
      ["wait", { kind: "wait", seconds: CLICK_GAP_SECONDS }],
      ["mouse", 1],
      ["wait", { kind: "wait", seconds: CLICK_HOLD_SECONDS }],
      ["mouse", 2],
      ["key", { kind: "key", code: 0x37, down: false, flags: 0 }],
    ]);
    expect(
      planned.flatMap((event) =>
        event.kind === "mouse" && event.type !== 5 ? [event.clicks] : [],
      ),
    ).toEqual([1, 1, 2, 2]);
  });

  it("right-clicks with the right button", () => {
    const [down, up] = events({ action: "click", x: 10, y: 10, button: "right" }).filter(
      (event) => event.kind === "mouse" && event.type !== 5,
    );
    expect([down, up]).toMatchObject([
      { type: 3, button: 1 },
      { type: 4, button: 1 },
    ]);
  });

  // Chrome loses a button-up that arrives with its button-down, so the click never happens.
  it("holds the button down briefly before letting go", () => {
    expect(events({ action: "click", x: 10, y: 10 }).map((event) => event.kind)).toEqual([
      "mouse",
      "wait",
      "mouse",
      "wait",
      "mouse",
    ]);
    expect(CLICK_HOLD_SECONDS).toBeGreaterThanOrEqual(0.03);
  });

  it("scrolls down with a negative wheel delta, as CoreGraphics counts it", () => {
    expect(events({ action: "scroll", deltaY: 3 })).toEqual([
      { kind: "scroll", lines: -3, columns: -0 },
    ]);
  });

  it("presses a combo with its modifiers held", () => {
    expect(events({ action: "key", keys: "cmd+shift+t" })).toEqual([
      { kind: "key", code: 0x37, down: true, flags: 0x100000 },
      { kind: "key", code: 0x38, down: true, flags: 0x120000 },
      { kind: "key", code: 0x11, down: true, flags: 0x120000 },
      { kind: "key", code: 0x11, down: false, flags: 0x120000 },
      { kind: "key", code: 0x38, down: false, flags: 0x100000 },
      { kind: "key", code: 0x37, down: false, flags: 0 },
    ]);
  });

  it.each([
    [{ action: "click", x: 1300, y: 10 }, /outside the screenshot, which is 1238x800/],
    [{ action: "click", x: 10 }, /click needs x and y/],
    [{ action: "drag", x: 1, y: 1 }, /drag needs toX and toY/],
    [{ action: "click", x: 1, y: 1, clickCount: 4 }, /clickCount is 1, 2 or 3/],
    [{ action: "scroll", x: 5, deltaY: 1 }, /both x and y, or neither/],
    [{ action: "scroll", deltaY: 0.2 }, /at least one line/],
    [{ action: "type", text: "" }, /type needs text/],
    [{ action: "key" }, /key needs keys/],
  ] satisfies ReadonlyArray<readonly [ComputerAction, RegExp]>)("refuses %o", (action, message) => {
    expect(refusal(action)).toMatch(message);
  });
});

describe("planAction on another display", () => {
  it("maps the display's screenshot pixels into global points from its corner", () => {
    // A 1920x1080 display to the right of the built-in one, its top 100 points higher.
    const planned = planAction(
      { action: "click", x: 640, y: 360 },
      { x: 1728, y: -100, width: 1920, height: 1080 },
    );
    if (Result.isFailure(planned) || planned.success.kind !== "events") {
      throw new Error("expected events");
    }
    expect(planned.success.events[0]).toMatchObject({ x: 1728 + 960, y: -100 + 540 });
  });
});
