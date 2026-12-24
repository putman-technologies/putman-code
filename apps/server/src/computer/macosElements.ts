import * as Result from "effect/Result";

/**
 * The element list: a window's controls and text read through macOS accessibility, so an agent
 * can name what it wants ("press e12") instead of guessing pixels. Reading never changes what the
 * user sees. Each element is found again by its path of child indexes from the window, checked
 * against its role, so a ref still works after the screenshot as long as the window keeps it.
 */

/** Which window a script reads: the app's focused window, or the one the window server listed. */
export type ElementRoot =
  | { readonly kind: "focused" }
  | {
      readonly kind: "window";
      readonly title: string;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };

/** A rectangle in global display points. */
export interface Frame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One node the snapshot script reports. */
export interface RawElement {
  /** `w.3.0.12` for the window's descendants, `m0.2` for an open menu's. */
  readonly path: string;
  /** Open sections around it, outermost first. */
  readonly depth: number;
  readonly role: string;
  readonly subrole: string;
  readonly name: string;
  readonly value: string | number | boolean | null;
  readonly placeholder: string;
  readonly focused: boolean;
  readonly enabled: boolean;
  readonly selected: boolean;
  readonly frame: Frame | null;
  /** A heading line for a toolbar, sheet, list or page, without a ref. */
  readonly section: boolean;
}

export interface RawSnapshot {
  readonly elements: ReadonlyArray<RawElement>;
  readonly window: { readonly title: string; readonly frame: Frame | null } | null;
  /** A browser's page area, where its own page reading takes over. */
  readonly webArea: Frame | null;
  readonly truncated: boolean;
}

/** How an agent's ref is found again. */
export interface AxLocator {
  readonly kind: "ax";
  readonly pid: number;
  readonly root: ElementRoot;
  readonly path: string;
  readonly role: string;
  readonly name: string;
  readonly frame: Frame | null;
}

/** Maps a global point to a pixel in the screenshot the agent saw. */
export type ToPixel = (x: number, y: number) => { readonly x: number; readonly y: number } | null;

const ROLE_NAMES: Record<string, string> = {
  AXButton: "button",
  AXCheckBox: "checkbox",
  AXRadioButton: "radio",
  AXPopUpButton: "popup",
  AXMenuButton: "menu button",
  AXComboBox: "combobox",
  AXTextField: "text field",
  AXTextArea: "text area",
  AXSlider: "slider",
  AXLink: "link",
  AXMenuItem: "menu item",
  AXMenuBarItem: "menu",
  AXDisclosureTriangle: "disclosure",
  AXIncrementor: "stepper",
  AXColorWell: "color well",
  AXDateField: "date field",
  AXRow: "row",
  AXCell: "cell",
  AXStaticText: "text",
  AXHeading: "heading",
  AXImage: "image",
};

const SUBROLE_NAMES: Record<string, string> = {
  AXSearchField: "search field",
  AXSecureTextField: "password field",
  AXSwitch: "switch",
  AXToggle: "toggle",
  AXTabButton: "tab",
  AXCloseButton: "close button",
  AXMinimizeButton: "minimize button",
  AXZoomButton: "zoom button",
  AXFullScreenButton: "full screen button",
};

const SECTION_NAMES: Record<string, string> = {
  AXToolbar: "toolbar",
  AXSheet: "sheet",
  AXTabGroup: "tabs",
  AXList: "list",
  AXTable: "table",
  AXOutline: "outline",
  AXWebArea: "web page",
  AXBrowser: "browser",
  AXDrawer: "drawer",
  AXPopover: "popover",
  AXMenu: "menu",
  AXGroup: "group",
  AXScrollArea: "scroll area",
  AXSplitGroup: "split view",
  AXRadioGroup: "options",
  AXWindow: "dialog",
};

const TEXT_INPUT_ROLES = new Set(["AXTextField", "AXTextArea", "AXComboBox", "AXDateField"]);
const VALUE_ROLES = new Set(["AXSlider", "AXIncrementor", "AXPopUpButton", "AXMenuButton"]);
const CHECKED_ROLES = new Set(["AXCheckBox", "AXRadioButton"]);

const NAME_MAX = 80;
const TEXT_MAX = 120;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

const quote = (text: string) => JSON.stringify(text);

const roleName = (role: string, subrole: string): string =>
  SUBROLE_NAMES[subrole] ?? ROLE_NAMES[role] ?? role.replace(/^AX/, "").toLowerCase();

/** One element's line without its ref: role, name, value, state and center pixel. */
const describe = (element: RawElement, toPixel: ToPixel): string => {
  const parts: string[] = [];
  const role = roleName(element.role, element.subrole);
  const secure = element.subrole === "AXSecureTextField";
  if (element.role === "AXStaticText" || element.role === "AXHeading") {
    const text =
      typeof element.value === "string" && element.value.trim() !== ""
        ? element.value
        : element.name;
    parts.push(
      element.role === "AXHeading"
        ? `heading ${quote(clip(text, TEXT_MAX))}`
        : quote(clip(text, TEXT_MAX)),
    );
  } else {
    parts.push(role);
    if (element.name.trim() !== "") parts.push(quote(clip(element.name, NAME_MAX)));
    if (TEXT_INPUT_ROLES.has(element.role)) {
      if (secure) {
        parts.push(
          typeof element.value === "string" && element.value !== "" ? "(filled)" : "(empty)",
        );
      } else {
        parts.push(
          `value=${quote(typeof element.value === "string" ? clip(element.value, NAME_MAX) : "")}`,
        );
      }
      if (element.placeholder.trim() !== "" && element.name.trim() === "") {
        parts.push(`placeholder=${quote(clip(element.placeholder, NAME_MAX))}`);
      }
    } else if (CHECKED_ROLES.has(element.role) && element.subrole !== "AXTabButton") {
      parts.push(
        element.value === 1 || element.value === true
          ? "checked"
          : element.value === 2
            ? "mixed"
            : "unchecked",
      );
    } else if (VALUE_ROLES.has(element.role) && element.value !== null && element.value !== "") {
      parts.push(`value=${quote(clip(String(element.value), NAME_MAX))}`);
    }
  }
  if (element.focused) parts.push("focused");
  if (element.selected || (element.subrole === "AXTabButton" && element.value === 1)) {
    parts.push("selected");
  }
  if (!element.enabled) parts.push("disabled");
  if (element.frame !== null) {
    const center = toPixel(
      element.frame.x + element.frame.width / 2,
      element.frame.y + element.frame.height / 2,
    );
    if (center !== null) parts.push(`@${Math.round(center.x)},${Math.round(center.y)}`);
  }
  return parts.join(" ");
};

const sectionLine = (element: RawElement): string => {
  const kind =
    element.role === "AXWindow"
      ? element.subrole === "AXDialog" || element.subrole === "AXSystemDialog"
        ? "dialog"
        : "window"
      : (SECTION_NAMES[element.role] ?? roleName(element.role, element.subrole));
  return element.name.trim() === ""
    ? `${kind}:`
    : `${kind} ${quote(clip(element.name, NAME_MAX))}:`;
};

export interface FormattedElements {
  /** The list as the agent reads it. */
  readonly text: string;
  /** Each ref's element, to act on later. */
  readonly refs: ReadonlyMap<string, AxLocator>;
}

/**
 * The agent's list: refs from `firstRef` on, sections as headings, indented by depth. Elements
 * whose center falls outside the screenshot are left out, since the agent can't see them.
 */
export const formatElements = (
  snapshot: RawSnapshot,
  options: {
    readonly pid: number;
    readonly root: ElementRoot;
    readonly toPixel: ToPixel;
    readonly firstRef?: number;
    readonly refPrefix?: string;
  },
): FormattedElements => {
  const lines: Array<{ readonly depth: number; readonly text: string; readonly section: boolean }> =
    [];
  const refs = new Map<string, AxLocator>();
  let next = options.firstRef ?? 1;
  const prefix = options.refPrefix ?? "e";
  for (const element of snapshot.elements) {
    const depth = Math.max(0, element.depth);
    if (element.section) {
      lines.push({ depth, text: sectionLine(element), section: true });
      continue;
    }
    if (element.frame !== null) {
      const center = options.toPixel(
        element.frame.x + element.frame.width / 2,
        element.frame.y + element.frame.height / 2,
      );
      if (center === null) continue;
    }
    const ref = `${prefix}${next++}`;
    refs.set(ref, {
      kind: "ax",
      pid: options.pid,
      root: options.root,
      path: element.path,
      role: element.role,
      name: element.name,
      frame: element.frame,
    });
    lines.push({ depth, text: `${ref} ${describe(element, options.toPixel)}`, section: false });
  }
  // A section heading stays only when something is listed inside it.
  const kept: string[] = [];
  let nextDepth = -1;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (line.section && nextDepth <= line.depth) continue;
    kept.unshift(`${"  ".repeat(line.depth)}${line.text}`);
    nextDepth = line.depth;
  }
  if (snapshot.truncated) {
    kept.push("… more elements not listed: the window has too many. Scroll, zoom, or use pixels.");
  }
  return { text: kept.join("\n"), refs };
};

/** Reads a snapshot script's JSON. */
export const parseSnapshot = (text: string): Result.Result<RawSnapshot, string> => {
  try {
    const value = JSON.parse(text) as RawSnapshot;
    if (!Array.isArray(value.elements))
      return Result.fail("The element list came back unreadable.");
    return Result.succeed(value);
  } catch {
    return Result.fail("The element list came back unreadable.");
  }
};

// Enough for a busy window; past these the list says it stopped early.
const MAX_NODES = 4000;
const MAX_ELEMENTS = 250;
const MAX_MILLISECONDS = 2500;

/**
 * Accessibility helpers every element script starts with. AX functions are bound by hand: imported
 * through ApplicationServices, JXA hands their out values back as refs it cannot read. Points and
 * sizes come out of AXValues as raw struct bytes, read through an NSData's base64.
 */
const PRELUDE = `ObjC.import('Foundation'); ObjC.import('AppKit');
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id *']]);
ObjC.bindFunction('AXUIElementCopyMultipleAttributeValues', ['int', ['id', 'id', 'int', 'id *']]);
ObjC.bindFunction('AXUIElementCopyActionNames', ['int', ['id', 'id *']]);
ObjC.bindFunction('AXUIElementIsAttributeSettable', ['int', ['id', 'id', 'bool *']]);
ObjC.bindFunction('AXUIElementSetAttributeValue', ['int', ['id', 'id', 'id']]);
ObjC.bindFunction('AXUIElementPerformAction', ['int', ['id', 'id']]);
ObjC.bindFunction('AXValueGetValue', ['bool', ['id', 'int', 'void *']]);
ObjC.bindFunction('AXValueCreate', ['id', ['int', 'void *']]);
ObjC.bindFunction('AXValueGetTypeID', ['unsigned long', []]);
ObjC.bindFunction('CFGetTypeID', ['unsigned long', ['id']]);
const AX_VALUE_TYPE = $.AXValueGetTypeID();
function attr(el, name) {
  const out = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(name), out) !== 0) return null;
  return out[0];
}
function plain(value) {
  if (value === null || value === undefined) return null;
  try {
    if ($.CFGetTypeID(value) === AX_VALUE_TYPE) return null;
    const v = ObjC.unwrap(value);
    return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : null;
  } catch (e) { return null; }
}
function str(el, name) { const v = plain(attr(el, name)); return typeof v === 'string' ? v : ''; }
function actions(el) {
  const out = Ref();
  if ($.AXUIElementCopyActionNames(el, out) !== 0) return [];
  try { return ObjC.deepUnwrap(out[0]) || []; } catch (e) { return []; }
}
function settable(el, name) {
  const out = Ref();
  return $.AXUIElementIsAttributeSettable(el, $(name), out) === 0 && !!out[0];
}
function count(array) { try { const n = Number(array.count); return isNaN(n) ? 0 : n; } catch (e) { return 0; } }
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function fromBase64(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i += 4) {
    const n = (B64.indexOf(text[i]) << 18) | (B64.indexOf(text[i + 1]) << 12) |
      ((B64.indexOf(text[i + 2]) & 63) << 6) | (B64.indexOf(text[i + 3]) & 63);
    bytes.push((n >> 16) & 255);
    if (text[i + 2] !== '=') bytes.push((n >> 8) & 255);
    if (text[i + 3] !== '=') bytes.push(n & 255);
  }
  return bytes;
}
function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] +
      (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[n & 63] : '=');
  }
  return out;
}
// kAXValueCGPointType 1 and kAXValueCGSizeType 2: two little-endian doubles.
function pair(value, type) {
  if (value === null || value === undefined) return null;
  try { if ($.CFGetTypeID(value) !== AX_VALUE_TYPE) return null; } catch (e) { return null; }
  const buffer = $.NSMutableData.dataWithLength(16);
  if (!$.AXValueGetValue(value, type, buffer.mutableBytes)) return null;
  const view = new DataView(new Uint8Array(fromBase64(buffer.base64EncodedStringWithOptions(0).js)).buffer);
  return [view.getFloat64(0, true), view.getFloat64(8, true)];
}
function frameOf(position, size) {
  const p = pair(position, 1), s = pair(size, 2);
  return p && s ? { x: p[0], y: p[1], width: s[0], height: s[1] } : null;
}
function elementFrame(el) { return frameOf(attr(el, 'AXPosition'), attr(el, 'AXSize')); }
function setRange(el, location, length) {
  const bytes = [];
  for (const value of [location, length]) {
    let rest = value;
    for (let i = 0; i < 8; i++) { bytes.push(rest % 256); rest = Math.floor(rest / 256); }
  }
  const data = $.NSData.alloc.initWithBase64EncodedStringOptions($(toBase64(bytes)), 0);
  const range = data && !data.isNil() ? $.AXValueCreate(4, data.bytes) : null;
  return !!range && $.AXUIElementSetAttributeValue(el, $('AXSelectedTextRange'), range) === 0;
}
function setBool(el, name, value) {
  return $.AXUIElementSetAttributeValue(el, $(name), $.NSNumber.numberWithBool(value)) === 0;
}
// Electron apps build their accessibility tree only for assistive apps that ask for it.
function wake(app) { try { setBool(app, 'AXManualAccessibility', true); } catch (e) {} }
function findRoot(app, root) {
  if (root.kind === 'window') {
    const windows = attr(app, 'AXWindows');
    let best = null, bestScore = -1;
    for (let i = 0; i < count(windows); i++) {
      const w = windows.objectAtIndex(i);
      const f = elementFrame(w);
      let score = 0;
      if (str(w, 'AXTitle') === root.title) score += 1;
      if (f && Math.abs(f.x - root.x) < 4 && Math.abs(f.y - root.y) < 4 &&
          Math.abs(f.width - root.width) < 4 && Math.abs(f.height - root.height) < 4) score += 2;
      if (score > bestScore) { best = w; bestScore = score; }
    }
    if (best && bestScore > 0) return best;
  }
  return attr(app, 'AXFocusedWindow') || attr(app, 'AXMainWindow') ||
    (count(attr(app, 'AXWindows')) > 0 ? attr(app, 'AXWindows').objectAtIndex(0) : null);
}
function openMenus(app) {
  const children = attr(app, 'AXChildren');
  const menus = [];
  for (let i = 0; i < count(children); i++) {
    const child = children.objectAtIndex(i);
    if (str(child, 'AXRole') === 'AXMenu') menus.push([child, 'm' + i]);
  }
  return menus;
}
`;

/** Reads the window's elements. `clip` is the screenshot's area: elements outside it are skipped. */
export const snapshotScript = (input: {
  readonly pid: number;
  readonly root: ElementRoot;
  readonly clip: Frame;
  /** Stop at a browser's page area: the page is read through the browser instead. */
  readonly skipWebArea: boolean;
}) => `${PRELUDE}
const input = ${JSON.stringify(input)};
const CONTROL = ${JSON.stringify(Object.keys(ROLE_NAMES).filter((role) => role !== "AXStaticText" && role !== "AXHeading" && role !== "AXImage"))};
const SECTION = ${JSON.stringify(Object.keys(SECTION_NAMES))};
const ATTRS = $(['AXRole', 'AXSubrole', 'AXTitle', 'AXDescription', 'AXValue', 'AXEnabled', 'AXFocused', 'AXPosition', 'AXSize', 'AXChildren', 'AXPlaceholderValue', 'AXSelected']);
const started = Date.now();
const app = $.AXUIElementCreateApplication(input.pid);
wake(app);
const win = findRoot(app, input.root);
// Some apps (Finder's lists) report AXFocused on every row; the app's focused element settles it.
const focusedEl = attr(app, 'AXFocusedUIElement');
const focusKey = focusedEl ? str(focusedEl, 'AXRole') + ' ' + JSON.stringify(elementFrame(focusedEl)) : null;
const out = [];
let visited = 0, truncated = false, webArea = null;
function overlaps(f, c) {
  return f && f.width > 0 && f.height > 0 && f.x < c.x + c.width && f.x + f.width > c.x &&
    f.y < c.y + c.height && f.y + f.height > c.y;
}
function intersect(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
  return { x, y, width: Math.max(0, r - x), height: Math.max(0, bottom - y) };
}
// Pages are read last: Chrome is slow to read them, and its tabs and address bar matter too.
const pages = [];
function walk(stack) {
  // Each item: element, path, section depth, clip, the listed control it sits in, root, page pass.
  while (stack.length > 0) {
    if (visited >= ${MAX_NODES} || out.length >= ${MAX_ELEMENTS} || Date.now() - started > ${MAX_MILLISECONDS}) { truncated = true; return; }
    const [el, path, depth, clipRect, owner, isRoot, late] = stack.pop();
    visited++;
    const values = Ref();
    if ($.AXUIElementCopyMultipleAttributeValues(el, ATTRS, 0, values) !== 0) continue;
    const v = values[0];
    const role = plain(v.objectAtIndex(0)) || '';
    const subrole = plain(v.objectAtIndex(1)) || '';
    const title = plain(v.objectAtIndex(2));
    const description = plain(v.objectAtIndex(3));
    const name = (typeof title === 'string' && title.trim() !== '' ? title : typeof description === 'string' ? description : '') || '';
    const value = plain(v.objectAtIndex(4));
    const enabled = plain(v.objectAtIndex(5)) !== false;
    const axFocused = plain(v.objectAtIndex(6)) === true;
    const selected = plain(v.objectAtIndex(11)) === true;
    const placeholder = plain(v.objectAtIndex(10));
    const frame = frameOf(v.objectAtIndex(7), v.objectAtIndex(8));
    const focused = focusKey === null ? axFocused : axFocused && role + ' ' + JSON.stringify(frame) === focusKey;
    // A zero-sized container can still hold visible children; only a sized one is clipped.
    const sized = frame !== null && frame.width > 0 && frame.height > 0;
    if (!isRoot && sized && !overlaps(frame, clipRect)) continue;
    // Chrome and Electron squash what's scrolled out of the page to 1 point at its edge.
    if (!isRoot && sized && (frame.width <= 1 || frame.height <= 1)) continue;
    const listable = frame === null || sized;
    let childDepth = depth, childOwner = owner, childClip = clipRect;
    if (role === 'AXWebArea') {
      if (!webArea && frame) webArea = frame;
      if (input.skipWebArea) continue;
      if (!late && !isRoot) { pages.push([el, path, depth, clipRect, owner, false, true]); continue; }
    }
    if (!isRoot && (role === 'AXScrollArea' || role === 'AXWebArea') && frame) childClip = intersect(clipRect, frame);
    const isControl = CONTROL.includes(role);
    const isText = role === 'AXStaticText' || role === 'AXHeading';
    const text = typeof value === 'string' && value.trim() !== '' ? value : name;
    const entry = { path, depth, role, subrole, name, value: typeof value === 'string' && value.length > 400 ? value.slice(0, 400) : value,
      placeholder: typeof placeholder === 'string' ? placeholder : '', focused, enabled, selected, frame, section: false };
    if (isControl) {
      if (listable) { out.push(entry); childOwner = entry; }
    } else if (isText) {
      if (text.trim() === '') {}
      else if (owner && owner.name.trim() === '') owner.name = text;
      else if (owner && owner.name.indexOf(text.trim()) >= 0) {}
      else if (listable) out.push(entry);
    } else if (role === 'AXImage') {
      if (name.trim() !== '' && !owner && listable) out.push(entry);
    } else if (!isRoot && SECTION.includes(role) && (role !== 'AXGroup' && role !== 'AXScrollArea' && role !== 'AXSplitGroup' || name.trim() !== '')) {
      out.push(Object.assign({}, entry, { section: true }));
      childDepth = depth + 1;
    }
    const children = v.objectAtIndex(9);
    const n = count(children);
    for (let i = n - 1; i >= 0; i--) {
      stack.push([children.objectAtIndex(i), path + '.' + i, childDepth, childClip, childOwner, false, late]);
    }
  }
}
for (const [menu, path] of openMenus(app)) walk([[menu, path, 0, input.clip, null, true, false]]);
if (win) walk([[win, 'w', 0, input.clip, null, true, false]]);
if (pages.length > 0 && !truncated) walk(pages.reverse());
// Back into the window's order: menus (m3) first, then the window (w.0.12) by child index.
function pathKey(path) { return path.split('.').map((part, i) => i === 0 ? (part[0] === 'm' ? 0 : 1e6) + (Number(part.slice(1)) || 0) : Number(part)); }
out.sort((a, b) => {
  const x = pathKey(a.path), y = pathKey(b.path);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
});
JSON.stringify({
  elements: out,
  window: win ? { title: str(win, 'AXTitle'), frame: elementFrame(win) } : null,
  webArea,
  truncated,
});`;

/** What to do with a ref's element. */
export type ElementOperation =
  | { readonly kind: "press" }
  | { readonly kind: "type"; readonly text: string; readonly replace: boolean }
  | { readonly kind: "focus" }
  | { readonly kind: "reveal" };

/**
 * What an element script did. `pointAt` asks for a pointer click there instead (nothing to press),
 * `typeAfter` asks for the text to be typed as keys, the element now focused.
 */
export interface ElementReport {
  readonly done: string;
  readonly frame: Frame | null;
  readonly pointAt?: { readonly x: number; readonly y: number };
  readonly typeAfter?: boolean;
  readonly selectAllFirst?: boolean;
}

/** Finds a ref's element again and acts on it through accessibility where it can. */
export const elementScript = (locator: AxLocator, operation: ElementOperation) => `${PRELUDE}
const locator = ${JSON.stringify(locator)};
const op = ${JSON.stringify(operation)};
const app = $.AXUIElementCreateApplication(locator.pid);
wake(app);
function nameOf(el) { const t = str(el, 'AXTitle'); return t.trim() !== '' ? t : str(el, 'AXDescription'); }
function resolve() {
  const parts = locator.path.split('.');
  let el = null;
  if (parts[0] === 'w') el = findRoot(app, locator.root);
  else {
    const children = attr(app, 'AXChildren');
    const index = Number(parts[0].slice(1));
    el = index < count(children) ? children.objectAtIndex(index) : null;
  }
  const top = el;
  for (let i = 1; el && i < parts.length; i++) {
    const children = attr(el, 'AXChildren');
    const index = Number(parts[i]);
    el = index < count(children) ? children.objectAtIndex(index) : null;
  }
  if (el && str(el, 'AXRole') === locator.role) return el;
  // The window changed around it: look for the same role and name anywhere in the window.
  if (!top || locator.name.trim() === '') return null;
  const stack = [top];
  let visited = 0;
  while (stack.length > 0 && visited < 3000) {
    const node = stack.pop(); visited++;
    if (str(node, 'AXRole') === locator.role && nameOf(node) === locator.name) return node;
    const children = attr(node, 'AXChildren');
    for (let i = count(children) - 1; i >= 0; i--) stack.push(children.objectAtIndex(i));
  }
  return null;
}
const TEXT_ROLES = ['AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox'];
// Not named run: osascript would call it a second time as the script's handler, acting twice.
function useElement() {
  const el = resolve();
  if (!el) return { error: 'gone' };
  const role = str(el, 'AXRole');
  const frame = elementFrame(el);
  const center = frame ? { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 } : null;
  const names = actions(el);
  if (op.kind === 'reveal') {
    if (names.includes('AXScrollToVisible') && $.AXUIElementPerformAction(el, $('AXScrollToVisible')) === 0) return { done: 'ax-reveal', frame: elementFrame(el) };
    return { done: 'none', frame, pointAt: center };
  }
  if (op.kind === 'press') {
    if (TEXT_ROLES.includes(role) && settable(el, 'AXFocused') && setBool(el, 'AXFocused', true)) return { done: 'ax-focus', frame };
    for (const action of ['AXPress', 'AXPick', 'AXConfirm']) {
      if (names.includes(action) && $.AXUIElementPerformAction(el, $(action)) === 0) return { done: 'ax-' + action.slice(2).toLowerCase(), frame };
    }
    if ((role === 'AXRow' || role === 'AXCell') && settable(el, 'AXSelected') && setBool(el, 'AXSelected', true)) return { done: 'ax-select', frame };
    return { done: 'none', frame, pointAt: center };
  }
  // focus and type
  let focused = settable(el, 'AXFocused') && setBool(el, 'AXFocused', true);
  if (!focused && names.includes('AXPress')) focused = $.AXUIElementPerformAction(el, $('AXPress')) === 0;
  if (op.kind === 'focus') return focused ? { done: 'ax-focus', frame } : { done: 'none', frame, pointAt: center };
  if (op.replace) {
    if (settable(el, 'AXValue') && $.AXUIElementSetAttributeValue(el, $('AXValue'), $(op.text)) === 0) return { done: 'ax-set-value', frame };
    const length = str(el, 'AXValue').length;
    if (settable(el, 'AXSelectedTextRange') && setRange(el, 0, length) && settable(el, 'AXSelectedText') &&
        $.AXUIElementSetAttributeValue(el, $('AXSelectedText'), $(op.text)) === 0) return { done: 'ax-replace', frame };
    return focused ? { done: 'ax-focus', frame, typeAfter: true, selectAllFirst: true } : { done: 'none', frame, pointAt: center, typeAfter: true, selectAllFirst: true };
  }
  if (settable(el, 'AXSelectedText') && $.AXUIElementSetAttributeValue(el, $('AXSelectedText'), $(op.text)) === 0) return { done: 'ax-insert', frame };
  return focused ? { done: 'ax-focus', frame, typeAfter: true } : { done: 'none', frame, pointAt: center, typeAfter: true };
}
JSON.stringify(useElement());`;

/** Reads an element script's JSON, or why the element can't be used. */
export const parseElementReport = (
  text: string,
  ref: string,
): Result.Result<ElementReport, string> => {
  try {
    const value = JSON.parse(text) as ElementReport & { readonly error?: string };
    if (value.error === "gone") {
      return Result.fail(
        `${ref} is no longer in the window. Take a new screenshot and use a ref from its elements.`,
      );
    }
    if (typeof value.done !== "string") return Result.fail(`${ref} could not be used.`);
    return Result.succeed(value);
  } catch {
    return Result.fail(`${ref} could not be used: macOS answered unreadably.`);
  }
};
