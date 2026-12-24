import { describe, expect, it } from "@effect/vitest";
import * as Result from "effect/Result";

import {
  browserKind,
  browserScript,
  formatPage,
  PAGE_SNAPSHOT_JS,
  pageActJs,
  pageLine,
  type PageSnapshot,
  pageViewport,
  parseBrowserReply,
  parsePageReport,
  toPage,
  toScreen,
} from "./macosBrowser.ts";

const page = (items: PageSnapshot["items"], truncated = false): PageSnapshot => ({
  url: "https://example.com/signup",
  title: "Sign up",
  innerWidth: 800,
  innerHeight: 600,
  outerWidth: 800,
  outerHeight: 700,
  items,
  truncated,
});

describe("browserKind", () => {
  it.each([
    ["Google Chrome", "chromium"],
    ["google chrome.app", "chromium"],
    ["Brave Browser", "chromium"],
    ["Microsoft Edge", "chromium"],
    ["Arc", "chromium"],
    ["Safari", "safari"],
    ["Finder", null],
    ["Firefox", null],
  ])("%s → %s", (app, kind) => {
    expect(browserKind(app)).toBe(kind);
  });
});

describe("viewport", () => {
  it("takes the page area accessibility reports, scaled to CSS pixels", () => {
    const viewport = pageViewport(page([]), { x: 100, y: 180, width: 1600, height: 1200 }, null);
    expect(viewport).toEqual({ x: 100, y: 180, scale: 2 });
    expect(toScreen(viewport!, 10, 20)).toEqual({ x: 120, y: 220 });
    expect(toPage(viewport!, page([]), 120, 220)).toEqual({ x: 10, y: 20 });
    expect(toPage(viewport!, page([]), 50, 220)).toBeNull();
  });

  it("falls back to the window's bottom edge, under the toolbars", () => {
    expect(pageViewport(page([]), null, { x: 0, y: 25, width: 800, height: 700 })).toEqual({
      x: 0,
      y: 125,
      scale: 1,
    });
  });
});

describe("formatPage", () => {
  it("lists page items with refs after the window's, and the off-screen ones under a heading", () => {
    const formatted = formatPage(
      page(
        [
          {
            id: "s-0",
            role: "email field",
            name: "Email",
            value: "",
            placeholder: "you@example.com",
            states: ["required"],
            rect: [10, 20, 200, 30],
            offscreen: false,
          },
          {
            id: "s-1",
            role: "password field",
            name: "Password",
            value: "",
            placeholder: "",
            states: ["(filled)"],
            rect: [10, 60, 200, 30],
            offscreen: false,
          },
          {
            id: "s-2",
            role: "link",
            name: "Terms",
            value: "",
            placeholder: "",
            states: [],
            rect: [10, 900, 50, 20],
            offscreen: true,
          },
        ],
        true,
      ),
      {
        app: "Google Chrome",
        browser: "chromium",
        viewport: { x: 0, y: 100, scale: 1 },
        toPixel: (x, y) => ({ x, y }),
        firstRef: 4,
        depth: 1,
      },
    );
    expect(formatted.lines).toEqual([
      '  e4 email field "Email" required @110,135',
      '  e5 password field "Password" (filled) @110,175',
      "  further down the page (scroll, or click or type by ref, which scrolls):",
      '  e6 link "Terms"',
      "  … more of the page not listed. Scroll to see more.",
    ]);
    expect(formatted.refs.get("e6")).toEqual({
      kind: "dom",
      app: "Google Chrome",
      browser: "chromium",
      id: "s-2",
      role: "link",
      name: "Terms",
      point: null,
    });
    expect(formatted.refs.get("e4")?.point).toEqual({ x: 110, y: 135 });
  });

  it("names the page by title and address", () => {
    expect(pageLine(page([]))).toBe("Sign up (https://example.com/signup)");
    expect(pageLine({ title: " ", url: "https://a.test/" })).toBe("https://a.test/");
  });
});

describe("parseBrowserReply", () => {
  it("returns the page script's value", () => {
    expect(parseBrowserReply('{"ok":true,"value":"{}"}')).toEqual(Result.succeed("{}"));
  });

  it.each([
    [
      '{"error":"script","message":"Error: Executing JavaScript through AppleScript is turned off. To turn it on, from the menu bar, go to View > Developer > Allow JavaScript from Apple Events.","number":12}',
      "scripting_off",
    ],
    [
      '{"error":"script","message":"Error: Not authorized to send Apple events to Google Chrome.","number":-1743}',
      "not_authorized",
    ],
    ['{"error":"no_window"}', "no_window"],
    ['{"error":"not_running"}', "no_window"],
    ['{"error":"script","message":"Error: something else","number":-2700}', "failed"],
    ["garbage", "failed"],
  ])("%s → %s", (reply, refusal) => {
    const parsed = parseBrowserReply(reply);
    expect(Result.isFailure(parsed) && parsed.failure.refusal).toBe(refusal);
  });
});

describe("parsePageReport", () => {
  it("names a ref that left the page", () => {
    expect(parsePageReport('{"error":"gone"}', "e9")).toEqual(
      Result.fail(
        "e9 is no longer on the page. Take a new screenshot and use a ref from its elements.",
      ),
    );
  });
});

describe("page scripts", () => {
  it.each([
    ["snapshot", PAGE_SNAPSHOT_JS],
    ["click", pageActJs({ op: "click", id: "a-1", button: "left", clickCount: 2 })],
    [
      "type",
      pageActJs({ op: "type", id: "a-1", text: 'it\'s "x"\n`${y}`</script>', replace: true }),
    ],
    ["key", pageActJs({ op: "key", key: "return", modifiers: [] })],
    ["scroll", pageActJs({ op: "scroll", x: 1, y: 2, deltaX: 0, deltaY: 3 })],
    ["focus", pageActJs({ op: "focus", id: "a-1" })],
    ["probe", pageActJs({ op: "probe" })],
  ])("%s parses as JavaScript", (_name, script) => {
    expect(() => new Function(`return ${script}`)).not.toThrow();
  });

  it("wraps page scripts in browser scripts that parse and have no run handler", () => {
    for (const kind of ["chromium", "safari"] as const) {
      const script = browserScript("Google Chrome", kind, PAGE_SNAPSHOT_JS);
      expect(() => new Function(script)).not.toThrow();
      // osascript calls a top-level run() again after the script: the page script ran twice.
      expect(script).not.toMatch(/^\s*function run\s*\(/m);
    }
  });
});
