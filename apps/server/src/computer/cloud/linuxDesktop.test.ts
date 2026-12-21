import { describe, expect, it } from "@effect/vitest";
import type { ComputerAction } from "@t3tools/contracts";
import * as Result from "effect/Result";

import {
  CLOUD_SCREEN,
  desktopActionCommand,
  parseDesktopReport,
  screenshotCommand,
  xKeyCombo,
} from "./linuxDesktop.ts";

const command = (action: ComputerAction) => {
  const planned = desktopActionCommand(action, CLOUD_SCREEN);
  if (Result.isFailure(planned)) throw new Error(planned.failure);
  return planned.success;
};

const firstLine = (action: ComputerAction) => command(action).script.split("\n")[0];

const refusal = (action: ComputerAction) => {
  const planned = desktopActionCommand(action, CLOUD_SCREEN);
  return Result.isFailure(planned) ? planned.failure : undefined;
};

describe("xKeyCombo", () => {
  it.each([
    ["return", "Return"],
    ["cmd+shift+t", "ctrl+shift+t"],
    ["Ctrl+L", "ctrl+l"],
    ["alt+f4", "alt+F4"],
    ["super", "super"],
    ["pagedown", "Next"],
    ["ctrl+/", "ctrl+slash"],
    ["shift+tab", "shift+Tab"],
  ])("maps %s to %s", (keys, chord) => {
    expect(xKeyCombo(keys)).toEqual(Result.succeed(chord));
  });

  it.each(["ctrl+", "hello", "x+y", "ctrl+é", "$(reboot)"])("refuses %s", (keys) => {
    expect(Result.isFailure(xKeyCombo(keys))).toBe(true);
  });
});

describe("desktopActionCommand", () => {
  it("clicks at the screen pixel with held modifiers", () => {
    expect(
      firstLine({ action: "click", x: 100.4, y: 50.6, clickCount: 2, modifiers: ["shift", "cmd"] }),
    ).toBe(
      "xdotool mousemove --sync 100 51 keydown shift ctrl click --repeat 2 --delay 80 1 keyup ctrl shift",
    );
  });

  it("right-clicks with button 3", () => {
    expect(firstLine({ action: "click", x: 1, y: 1, button: "right" })).toBe(
      "xdotool mousemove --sync 1 1 click --repeat 1 --delay 80 3",
    );
  });

  it("scrolls down and left with the wheel buttons", () => {
    expect(firstLine({ action: "scroll", x: 640, y: 400, deltaY: 3, deltaX: -2 })).toBe(
      "xdotool mousemove --sync 640 400 click --repeat 3 --delay 20 5 click --repeat 2 --delay 20 6",
    );
    expect(firstLine({ action: "scroll", deltaY: -1 })).toBe(
      "xdotool click --repeat 1 --delay 20 4",
    );
  });

  it("drags in steps with the button held", () => {
    const line = firstLine({ action: "drag", x: 0, y: 0, toX: 120, toY: 60 });
    expect(line).toMatch(/^xdotool mousemove --sync 0 0 mousedown 1 sleep 0\.05 mousemove 10 5 /);
    expect(line).toMatch(/mousemove 120 60 sleep 0\.01 mouseup 1$/);
  });

  it("types from stdin, never from the script", () => {
    const typed = command({ action: "type", text: "it's $(rm -rf /)\r\nnext" });
    expect(typed.script.split("\n")[0]).toBe("xdotool type --delay 8 --file -");
    expect(typed.script).not.toContain("rm -rf");
    expect(typed.stdin).toBe("it's $(rm -rf /)\nnext");
  });

  it("opens a web address from stdin", () => {
    const opened = command({ action: "open", url: "https://example.com/a?b=$(c)" });
    expect(opened.script).not.toContain("example.com");
    expect(opened.stdin).toBe("https://example.com/a?b=$(c)\n");
  });

  it("ends every action with a settle and a screenshot", () => {
    expect(command({ action: "key", keys: "ctrl+l" }).script).toBe(
      `xdotool key --clearmodifiers ctrl+l\nsleep 0.5\n${screenshotCommand.script}`,
    );
  });

  it.each([
    [{ action: "click" }, /needs x and y/],
    [{ action: "click", x: 1281, y: 10 }, /outside the screenshot, which is 1280x800/],
    [{ action: "click", x: 1, y: 1, clickCount: 4 }, /clickCount is 1, 2 or 3/],
    [{ action: "scroll", deltaY: 0 }, /at least one line/],
    [{ action: "scroll", x: 3, deltaY: 1 }, /both x and y, or neither/],
    [{ action: "type", text: "" }, /needs text/],
    [{ action: "key" }, /needs keys/],
    [{ action: "open", url: "file:///etc/passwd" }, /http or https/],
    [{ action: "open" }, /http or https/],
  ] satisfies ReadonlyArray<readonly [ComputerAction, RegExp]>)("refuses %o", (action, message) => {
    expect(refusal(action)).toMatch(message);
  });
});

describe("parseDesktopReport", () => {
  const image = "A".repeat(200);

  it("reads the window, size and image", () => {
    expect(parseDesktopReport(`WINDOW:Wikipedia - Chromium\nSIZE:1280 800\n${image}`)).toEqual(
      Result.succeed({
        window: "Wikipedia - Chromium",
        size: { width: 1280, height: 800 },
        jpegBase64: image,
      }),
    );
  });

  it("leaves out a missing window and size", () => {
    expect(parseDesktopReport(`WINDOW:\nSIZE:\n${image}\n`)).toEqual(
      Result.succeed({ window: undefined, size: undefined, jpegBase64: image }),
    );
  });

  it("fails without an image", () => {
    expect(Result.isFailure(parseDesktopReport("WINDOW:x\nSIZE:1280 800\n"))).toBe(true);
  });
});
