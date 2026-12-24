import * as NodeVM from "node:vm";

import { describe, expect, it } from "@effect/vitest";
import * as Result from "effect/Result";

import {
  type AxLocator,
  elementScript,
  formatElements,
  parseElementReport,
  parseSnapshot,
  type RawElement,
  type RawSnapshot,
  snapshotScript,
} from "./macosElements.ts";

const element = (overrides: Partial<RawElement>): RawElement => ({
  path: "w.0",
  depth: 0,
  role: "AXButton",
  subrole: "",
  name: "",
  value: null,
  placeholder: "",
  focused: false,
  enabled: true,
  selected: false,
  frame: { x: 100, y: 100, width: 40, height: 20 },
  section: false,
  ...overrides,
});

const snapshot = (elements: ReadonlyArray<RawElement>, truncated = false): RawSnapshot => ({
  elements,
  window: { title: "Mail", frame: { x: 0, y: 0, width: 1000, height: 800 } },
  webArea: null,
  truncated,
});

// Screenshot pixels at half the points, inside a 1000x800 point screen.
const toPixel = (x: number, y: number) =>
  x < 0 || y < 0 || x > 1000 || y > 800 ? null : { x: x / 2, y: y / 2 };

const format = (elements: ReadonlyArray<RawElement>, truncated = false) =>
  formatElements(snapshot(elements, truncated), {
    pid: 42,
    root: { kind: "focused" },
    toPixel,
  });

describe("formatElements", () => {
  it("lists controls with refs, names, values, states and center pixels", () => {
    const { text, refs } = format([
      element({ path: "w.0", name: "Send", focused: true }),
      element({
        path: "w.1",
        role: "AXTextField",
        name: "To",
        value: "ana@example.com",
        frame: { x: 200, y: 40, width: 300, height: 24 },
      }),
      element({ path: "w.2", role: "AXCheckBox", name: "Bold", value: 1 }),
      element({ path: "w.3", role: "AXButton", name: "Delete", enabled: false }),
      element({ path: "w.4", role: "AXStaticText", value: "3 unread messages" }),
    ]);
    expect(text).toBe(
      [
        'e1 button "Send" focused @60,55',
        'e2 text field "To" value="ana@example.com" @175,26',
        'e3 checkbox "Bold" checked @60,55',
        'e4 button "Delete" disabled @60,55',
        'e5 "3 unread messages" @60,55',
      ].join("\n"),
    );
    expect(refs.get("e2")).toEqual({
      kind: "ax",
      pid: 42,
      root: { kind: "focused" },
      path: "w.1",
      role: "AXTextField",
      name: "To",
      frame: { x: 200, y: 40, width: 300, height: 24 },
    } satisfies AxLocator);
  });

  it("never shows what a password field holds", () => {
    const { text } = format([
      element({
        role: "AXTextField",
        subrole: "AXSecureTextField",
        name: "Password",
        value: "hunter2",
      }),
    ]);
    expect(text).toBe('e1 password field "Password" (filled) @60,55');
    expect(text).not.toContain("hunter2");
  });

  it("shows a placeholder only for an unnamed field", () => {
    expect(
      format([element({ role: "AXTextField", subrole: "AXSearchField", placeholder: "Search" })])
        .text,
    ).toBe('e1 search field value="" placeholder="Search" @60,55');
  });

  it("indents by section and drops sections with nothing listed in them", () => {
    const { text } = format([
      element({ role: "AXToolbar", section: true, depth: 0 }),
      element({ path: "w.0.0", name: "Reply", depth: 1 }),
      element({ role: "AXSheet", name: "Empty", section: true, depth: 0 }),
      element({ role: "AXList", name: "Inbox", section: true, depth: 0 }),
      element({ role: "AXGroup", name: "Nested empty", section: true, depth: 1 }),
      element({ path: "w.2.0", role: "AXRow", name: "Hello", depth: 1, selected: true }),
    ]);
    expect(text).toBe(
      [
        "toolbar:",
        '  e1 button "Reply" @60,55',
        'list "Inbox":',
        '  e2 row "Hello" selected @60,55',
      ].join("\n"),
    );
  });

  it("leaves out elements whose center is off the screenshot, without spending a ref", () => {
    const { text, refs } = format([
      element({ name: "Hidden", frame: { x: 1200, y: 10, width: 20, height: 20 } }),
      element({ path: "w.1", name: "Shown" }),
    ]);
    expect(text).toBe('e1 button "Shown" @60,55');
    expect([...refs.keys()]).toEqual(["e1"]);
  });

  it("says when the window had too many elements", () => {
    expect(format([element({ name: "One" })], true).text).toMatch(/\n… more elements not listed/);
  });
});

describe("parseSnapshot", () => {
  it("reads the script's JSON", () => {
    const value = snapshot([element({ name: "OK" })]);
    expect(parseSnapshot(JSON.stringify(value))).toEqual(Result.succeed(value));
  });

  it("refuses anything else", () => {
    expect(Result.isFailure(parseSnapshot("execution error"))).toBe(true);
    expect(Result.isFailure(parseSnapshot("{}"))).toBe(true);
  });
});

describe("parseElementReport", () => {
  it("names a ref that left the window", () => {
    expect(parseElementReport('{"error":"gone"}', "e7")).toEqual(
      Result.fail(
        "e7 is no longer in the window. Take a new screenshot and use a ref from its elements.",
      ),
    );
  });

  it("reads what the script did", () => {
    expect(parseElementReport('{"done":"ax-press","frame":null}', "e1")).toEqual(
      Result.succeed({ done: "ax-press", frame: null }),
    );
  });
});

describe("element scripts", () => {
  const locator: AxLocator = {
    kind: "ax",
    pid: 7,
    root: { kind: "window", title: 'It\'s "quoted"', x: 0, y: 0, width: 10, height: 10 },
    path: "w.1.2",
    role: "AXButton",
    name: "</script> ${x}",
    frame: null,
  };

  // JXA is JavaScript: a script that doesn't parse fails on every Mac.
  it.each([
    [
      "snapshot",
      snapshotScript({
        pid: 7,
        root: locator.root,
        clip: { x: 0, y: 0, width: 10, height: 10 },
        skipWebArea: true,
      }),
    ],
    ["press", elementScript(locator, { kind: "press" })],
    ["type", elementScript(locator, { kind: "type", text: "a'b\"c\n`${d}`", replace: true })],
    ["focus", elementScript(locator, { kind: "focus" })],
    ["reveal", elementScript(locator, { kind: "reveal" })],
  ])("%s parses as JavaScript and has no run handler", (_name, script) => {
    expect(() => new Function(script)).not.toThrow();
    // osascript calls a top-level run() again after the script, so it would act twice.
    expect(script).not.toMatch(/^\s*function run\s*\(/m);
  });

  it("carries typed text as data, not code", () => {
    const script = elementScript(locator, {
      kind: "type",
      text: "'); doShellScript('x",
      replace: false,
    });
    expect(script).toContain(JSON.stringify("'); doShellScript('x"));
  });
});

/** A pretend macOS accessibility element for running the snapshot script outside a Mac. */
interface FakeElement {
  readonly role: string;
  readonly name?: string;
  readonly frame: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly focused?: boolean;
  readonly children?: ReadonlyArray<FakeElement>;
}

const ATTRIBUTE_ORDER = [
  "AXRole",
  "AXSubrole",
  "AXTitle",
  "AXDescription",
  "AXValue",
  "AXEnabled",
  "AXFocused",
  "AXPosition",
  "AXSize",
  "AXChildren",
  "AXPlaceholderValue",
  "AXSelected",
];

/** Runs a snapshot script the way osascript would, against `window` and its app. */
const runSnapshot = (script: string, window: FakeElement, focusedElement: FakeElement) => {
  const visits: string[] = [];
  const list = (items: ReadonlyArray<unknown>) => ({
    count: items.length,
    objectAtIndex: (index: number) => items[index] ?? null,
  });
  const pair = (a: number, b: number) => ({ axValue: [a, b] });
  const attribute = (element: FakeElement | "app", name: string): unknown => {
    if (element === "app") {
      if (name === "AXFocusedWindow") return window;
      if (name === "AXFocusedUIElement") return focusedElement;
      if (name === "AXChildren") return list([window]);
      return null;
    }
    switch (name) {
      case "AXRole":
        return element.role;
      case "AXTitle":
        return element.name ?? "";
      case "AXEnabled":
        return true;
      case "AXFocused":
        return element.focused === true;
      case "AXPosition":
        return pair(element.frame.x, element.frame.y);
      case "AXSize":
        return pair(element.frame.width, element.frame.height);
      case "AXChildren":
        return list(element.children ?? []);
      default:
        return null;
    }
  };
  const objc = Object.assign((value: unknown) => value, {
    AXValueGetTypeID: () => 99,
    CFGetTypeID: (value: unknown) =>
      typeof value === "object" && value !== null && "axValue" in value ? 99 : 1,
    AXUIElementCreateApplication: () => "app",
    AXUIElementSetAttributeValue: () => 0,
    AXUIElementCopyAttributeValue: (element: FakeElement | "app", name: string, out: unknown[]) => {
      out[0] = attribute(element, name);
      return out[0] === null ? -25205 : 0;
    },
    AXUIElementCopyMultipleAttributeValues: (
      element: FakeElement,
      _names: unknown,
      _options: number,
      out: unknown[],
    ) => {
      visits.push(element.name ?? element.role);
      out[0] = list(ATTRIBUTE_ORDER.map((name) => attribute(element, name)));
      return 0;
    },
    AXValueGetValue: (
      value: { axValue: [number, number] },
      _type: number,
      bytes: { doubles?: [number, number] },
    ) => {
      bytes.doubles = value.axValue;
      return true;
    },
    NSNumber: { numberWithBool: (value: boolean) => value },
    NSMutableData: {
      dataWithLength: () => {
        const bytes: { doubles?: [number, number] } = {};
        return {
          mutableBytes: bytes,
          base64EncodedStringWithOptions: () => ({
            js: Buffer.from(new Float64Array(bytes.doubles ?? [0, 0]).buffer).toString("base64"),
          }),
        };
      },
    },
  });
  const result = NodeVM.runInNewContext(script, {
    ObjC: {
      import: () => undefined,
      bindFunction: () => undefined,
      unwrap: (value: unknown) => value,
    },
    $: objc,
    Ref: () => [],
  }) as string;
  return { snapshot: JSON.parse(result) as RawSnapshot, visits };
};

describe("snapshot script", () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const address: FakeElement = {
    role: "AXTextField",
    name: "Address",
    frame: box(40, 10, 400, 30),
    focused: true,
  };
  const browser: FakeElement = {
    role: "AXWindow",
    name: "Shop",
    frame: box(0, 0, 1000, 800),
    children: [
      {
        role: "AXWebArea",
        name: "Shop page",
        frame: box(0, 100, 1000, 700),
        children: [
          { role: "AXButton", name: "Buy", frame: box(10, 110, 50, 20) },
          // Scrolled out of the page: Chrome squashes it to a sliver at the page's edge.
          { role: "AXLink", name: "Footer", frame: box(0, 100, 40, 1) },
        ],
      },
      {
        role: "AXToolbar",
        frame: box(0, 0, 1000, 100),
        children: [
          // Finder-style: claims focus though the app's focused element is the address field.
          { role: "AXButton", name: "Back", frame: box(0, 10, 30, 30), focused: true },
          address,
        ],
      },
    ],
  };
  const script = snapshotScript({
    pid: 7,
    root: { kind: "focused" },
    clip: box(0, 0, 1000, 800),
    skipWebArea: false,
  });

  it("reads the browser's own controls before the page, then lists everything in window order", () => {
    const { snapshot, visits } = runSnapshot(script, browser, address);
    expect(visits.indexOf("Back")).toBeLessThan(visits.indexOf("Buy"));
    expect(snapshot.elements.map((item) => [item.path, item.role, item.name])).toEqual([
      ["w.0", "AXWebArea", "Shop page"],
      ["w.0.0", "AXButton", "Buy"],
      ["w.1", "AXToolbar", ""],
      ["w.1.0", "AXButton", "Back"],
      ["w.1.1", "AXTextField", "Address"],
    ]);
    expect(snapshot.webArea).toEqual(box(0, 100, 1000, 700));
    expect(snapshot.truncated).toBe(false);
  });

  it("marks only the app's focused element as focused", () => {
    const { snapshot } = runSnapshot(script, browser, address);
    expect(snapshot.elements.filter((item) => item.focused).map((item) => item.name)).toEqual([
      "Address",
    ]);
  });

  it("leaves the page out when the browser reads it instead", () => {
    const { snapshot, visits } = runSnapshot(
      snapshotScript({
        pid: 7,
        root: { kind: "focused" },
        clip: box(0, 0, 1000, 800),
        skipWebArea: true,
      }),
      browser,
      address,
    );
    expect(visits).not.toContain("Buy");
    expect(snapshot.elements.map((item) => item.name)).toEqual(["", "Back", "Address"]);
  });
});
