import * as Result from "effect/Result";

import type { Frame, ToPixel } from "./macosElements.ts";

/**
 * Pages in the user's own signed-in browser, read and used by a script the browser runs in its
 * front tab over Apple Events: page controls that accessibility can't press still work, also in the
 * background. Needs View → Developer → Allow JavaScript from Apple Events; until then, accessibility.
 */

export type BrowserKind = "chromium" | "safari";

const BROWSERS: Record<string, BrowserKind> = {
  "google chrome": "chromium",
  "google chrome beta": "chromium",
  "google chrome dev": "chromium",
  "google chrome canary": "chromium",
  chromium: "chromium",
  "brave browser": "chromium",
  "microsoft edge": "chromium",
  arc: "chromium",
  vivaldi: "chromium",
  safari: "safari",
  "safari technology preview": "safari",
};

/** The browser family an app's scripting speaks, or null for an app that isn't a browser we drive. */
export const browserKind = (app: string): BrowserKind | null =>
  BROWSERS[
    app
      .trim()
      .toLowerCase()
      .replace(/\.app$/, "")
  ] ?? null;

/** How a browser names the switch that lets PutmanCode run page scripts. */
export const scriptingSwitch = (app: string, kind: BrowserKind) =>
  kind === "safari"
    ? `${app}: Settings → Advanced → Show features for web developers, then Develop → Allow JavaScript from Apple Events`
    : `${app}: View → Developer → Allow JavaScript from Apple Events`;

/** One control or heading the page script reports, in the page's CSS pixels. */
export interface PageItem {
  readonly id: string;
  readonly role: string;
  readonly name: string;
  readonly value: string;
  readonly placeholder: string;
  readonly states: ReadonlyArray<string>;
  readonly rect: readonly [number, number, number, number];
  readonly offscreen: boolean;
}

export interface PageSnapshot {
  readonly url: string;
  readonly title: string;
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly outerWidth: number;
  readonly outerHeight: number;
  readonly items: ReadonlyArray<PageItem>;
  readonly truncated: boolean;
}

/** How an agent's ref to a page element is found again. */
export interface DomLocator {
  readonly kind: "dom";
  readonly app: string;
  readonly browser: BrowserKind;
  readonly id: string;
  readonly role: string;
  readonly name: string;
  /** Its center on screen when listed, in global points, or null when it was off screen. */
  readonly point: { readonly x: number; readonly y: number } | null;
}

/** Where the page's viewport sits on screen, in global points, and points per CSS pixel. */
export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/**
 * The viewport from the page area accessibility reported, or else from the window: browsers draw
 * the page at the window's bottom edge, under their toolbars.
 */
export const pageViewport = (
  page: Pick<PageSnapshot, "innerWidth" | "innerHeight">,
  webArea: Frame | null,
  window: Frame | null,
): Viewport | null => {
  if (webArea !== null && page.innerWidth > 0) {
    return { x: webArea.x, y: webArea.y, scale: webArea.width / page.innerWidth };
  }
  if (window === null) return null;
  return {
    x: window.x + Math.max(0, (window.width - page.innerWidth) / 2),
    y: window.y + Math.max(0, window.height - page.innerHeight),
    scale: 1,
  };
};

/** A page point (CSS pixels in the viewport) as a global point. */
export const toScreen = (viewport: Viewport, x: number, y: number) => ({
  x: viewport.x + x * viewport.scale,
  y: viewport.y + y * viewport.scale,
});

/** A global point as a page point, or null outside the viewport. */
export const toPage = (
  viewport: Viewport,
  page: Pick<PageSnapshot, "innerWidth" | "innerHeight">,
  x: number,
  y: number,
) => {
  const px = (x - viewport.x) / viewport.scale;
  const py = (y - viewport.y) / viewport.scale;
  return px < 0 || py < 0 || px > page.innerWidth || py > page.innerHeight
    ? null
    : { x: px, y: py };
};

const NAME_MAX = 80;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

/** The page's lines for the element list, and each ref's locator. */
export const formatPage = (
  page: PageSnapshot,
  options: {
    readonly app: string;
    readonly browser: BrowserKind;
    readonly viewport: Viewport | null;
    readonly toPixel: ToPixel;
    readonly firstRef: number;
    readonly depth: number;
  },
): { readonly lines: ReadonlyArray<string>; readonly refs: ReadonlyMap<string, DomLocator> } => {
  const lines: string[] = [];
  const refs = new Map<string, DomLocator>();
  const indent = "  ".repeat(options.depth);
  let next = options.firstRef;
  let offscreenHeading = false;
  for (const item of page.items) {
    const ref = `e${next++}`;
    const center =
      options.viewport === null
        ? null
        : toScreen(
            options.viewport,
            item.rect[0] + item.rect[2] / 2,
            item.rect[1] + item.rect[3] / 2,
          );
    const pixel = center === null || item.offscreen ? null : options.toPixel(center.x, center.y);
    if (item.offscreen && !offscreenHeading) {
      lines.push(
        `${indent}further down the page (scroll, or click or type by ref, which scrolls):`,
      );
      offscreenHeading = true;
    }
    const parts = [ref];
    if (item.role === "heading") parts.push(`heading ${JSON.stringify(clip(item.name, NAME_MAX))}`);
    else {
      parts.push(item.role);
      if (item.name !== "") parts.push(JSON.stringify(clip(item.name, NAME_MAX)));
      // An editor's text is its name already.
      if (item.value !== "" && item.value !== item.name) {
        parts.push(`value=${JSON.stringify(clip(item.value, NAME_MAX))}`);
      }
      if (item.placeholder !== "" && item.name === "") {
        parts.push(`placeholder=${JSON.stringify(clip(item.placeholder, NAME_MAX))}`);
      }
    }
    parts.push(...item.states);
    if (pixel !== null) parts.push(`@${Math.round(pixel.x)},${Math.round(pixel.y)}`);
    lines.push(`${indent}${parts.join(" ")}`);
    refs.set(ref, {
      kind: "dom",
      app: options.app,
      browser: options.browser,
      id: item.id,
      role: item.role,
      name: item.name,
      point: pixel === null ? null : center,
    });
  }
  if (page.truncated) lines.push(`${indent}… more of the page not listed. Scroll to see more.`);
  return { lines, refs };
};

/** `Title (address)`, for the result's `page`. */
export const pageLine = (page: Pick<PageSnapshot, "title" | "url">) =>
  page.title.trim() === "" ? page.url : `${clip(page.title, 120)} (${page.url})`;

// Shared by the page scripts: finding elements through shadow roots and same-origin frames.
const PAGE_PRELUDE = `
const ATTR = 'data-t3-ref';
function roots(doc, offsetX, offsetY, list) {
  list.push([doc, offsetX, offsetY]);
  for (const el of doc.querySelectorAll('*')) {
    if (el.shadowRoot) roots(el.shadowRoot, offsetX, offsetY, list);
    if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
      let inner = null;
      try { inner = el.contentDocument; } catch (e) {}
      if (inner) { const r = el.getBoundingClientRect(); roots(inner, offsetX + r.left + el.clientLeft, offsetY + r.top + el.clientTop, list); }
    }
  }
  return list;
}
function findRef(id) {
  for (const [root, ox, oy] of roots(document, 0, 0, [])) {
    const el = root.querySelector('[' + ATTR + '="' + id + '"]');
    if (el) return [el, ox, oy];
  }
  return null;
}
function deepAt(x, y) {
  let doc = document, ox = 0, oy = 0;
  let el = doc.elementFromPoint(x, y);
  for (let i = 0; el && i < 20; i++) {
    if (el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x - ox, y - oy); if (inner && inner !== el) { el = inner; continue; } }
    if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
      let inner = null; try { inner = el.contentDocument; } catch (e) {}
      if (inner) { const r = el.getBoundingClientRect(); ox += r.left + el.clientLeft; oy += r.top + el.clientTop; const next = inner.elementFromPoint(x - ox, y - oy); if (next) { el = next; doc = inner; continue; } }
    }
    break;
  }
  return el ? [el, ox, oy] : null;
}
function rectOf(el, ox, oy) { const r = el.getBoundingClientRect(); return [r.left + ox, r.top + oy, r.width, r.height]; }
`;

const MAX_PAGE_ITEMS = 200;

/** Lists the page's controls and headings, marking each with a ref attribute for later. */
export const PAGE_SNAPSHOT_JS = `(() => {
${PAGE_PRELUDE}
const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role],[contenteditable],[tabindex],[onclick],label,h1,h2,h3';
const CONTROL_ROLES = ['button','link','checkbox','radio','switch','tab','menuitem','menuitemcheckbox','menuitemradio','option','combobox','textbox','searchbox','slider','spinbutton','treeitem','gridcell','row','listbox'];
const vw = innerWidth, vh = innerHeight;
function text(el) { return (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim(); }
function labelOf(el) {
  const aria = el.getAttribute('aria-label');
  if (aria && aria.trim()) return aria.trim();
  const by = el.getAttribute('aria-labelledby');
  if (by) { const t = by.split(/\\s+/).map((id) => { const n = el.ownerDocument.getElementById(id); return n ? text(n) : ''; }).join(' ').trim(); if (t) return t; }
  if (el.labels && el.labels.length) { const t = Array.from(el.labels).map(text).join(' ').trim(); if (t) return t; }
  const alt = el.getAttribute('alt') || el.getAttribute('title');
  if (alt && alt.trim()) return alt.trim();
  const tag = el.tagName;
  if (tag === 'INPUT' && ['button','submit','reset'].includes((el.type || '').toLowerCase())) return el.value || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return '';
  const t = text(el);
  if (t) return t.slice(0, 200);
  const img = el.querySelector && el.querySelector('img[alt],svg[aria-label],[aria-label]');
  return img ? (img.getAttribute('alt') || img.getAttribute('aria-label') || '') : '';
}
function roleOf(el) {
  const explicit = (el.getAttribute('role') || '').split(' ')[0];
  const tag = el.tagName;
  if (/^H[1-3]$/.test(tag) || explicit === 'heading') return 'heading';
  if (CONTROL_ROLES.includes(explicit) || explicit === 'alert') return explicit === 'textbox' ? 'text field' : explicit;
  if (tag === 'A') return 'link';
  if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
  if (tag === 'SELECT') return el.multiple ? 'listbox' : 'popup';
  if (tag === 'TEXTAREA') return 'text area';
  if (tag === 'INPUT') {
    const type = (el.type || 'text').toLowerCase();
    if (type === 'hidden') return null;
    if (['button','submit','reset','image'].includes(type)) return 'button';
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'range') return 'slider';
    if (type === 'file') return 'file picker';
    if (type === 'password') return 'password field';
    if (type === 'search') return 'search field';
    return type === 'text' ? 'text field' : type + ' field';
  }
  if (el.isContentEditable) return 'editor';
  if (tag === 'LABEL') return 'label';
  if (el.hasAttribute('onclick') || (el.hasAttribute('tabindex') && el.tabIndex >= 0)) return 'clickable';
  return null;
}
function shown(el, r) {
  if (r.width < 1 || r.height < 1) return false;
  const s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
}
const seenRole = new Map();
const PRESSABLE = ['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'checkbox', 'radio', 'switch', 'label'];
const onscreen = [], below = [];
// Ids are new on every reading, so a ref from an older reading can't land on another element.
const stamp = Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
let index = 0;
for (const [root, ox, oy] of roots(document, 0, 0, [])) {
  for (const old of root.querySelectorAll('[' + ATTR + ']')) old.removeAttribute(ATTR);
  for (const el of root.querySelectorAll(INTERACTIVE)) {
    if (seenRole.has(el)) continue;
    const role = roleOf(el);
    if (!role) continue;
    // A label is listed only for a control drawn by the label itself, such as a hidden checkbox.
    let control = null;
    if (role === 'label') { control = el.control; if (!control || shown(control, control.getBoundingClientRect())) continue; }
    const r = el.getBoundingClientRect();
    if (!shown(el, r)) continue;
    // Something inside a listed button or link (an icon, a span) adds nothing: clicks reach the outer one.
    let inner = false;
    if (!['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) && role !== 'heading') {
      for (let p = el.parentElement; p && !inner; p = p.parentElement) inner = PRESSABLE.includes(seenRole.get(p) || '');
    }
    if (inner) continue;
    seenRole.set(el, role);
    const x = r.left + ox, y = r.top + oy;
    const visible = x + r.width > 0 && y + r.height > 0 && x < vw && y < vh;
    const states = [];
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
    const checkable = control || el;
    if (checkable.checked === true || el.getAttribute('aria-checked') === 'true') states.push('checked');
    else if (role === 'checkbox' || role === 'radio' || role === 'switch' || (control && ['checkbox', 'radio'].includes(control.type))) states.push('unchecked');
    if (el.getAttribute('aria-selected') === 'true') states.push('selected');
    if (el.getAttribute('aria-expanded') === 'true') states.push('expanded');
    if (el.getAttribute('aria-expanded') === 'false') states.push('collapsed');
    if (el.required || el.getAttribute('aria-required') === 'true') states.push('required');
    if (el.getAttribute('aria-invalid') === 'true') states.push('invalid');
    const active = el.ownerDocument.activeElement;
    if (active === el) states.push('focused');
    let value = '';
    if (role === 'password field') { if (el.value) states.push('(filled)'); }
    else if (el.tagName === 'SELECT') value = Array.from(el.selectedOptions || []).map((o) => o.text.trim()).join(', ');
    else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') { if (!['checkbox','radio','button','submit','reset','image','file'].includes((el.type || '').toLowerCase())) value = el.value || ''; }
    else if (el.isContentEditable) value = text(el).slice(0, 200);
    const id = stamp + '-' + (index++);
    el.setAttribute(ATTR, id);
    const item = { id, role, name: labelOf(el), value, placeholder: el.getAttribute('placeholder') || '', states, rect: [x, y, r.width, r.height], offscreen: !visible };
    (visible ? onscreen : below).push(item);
  }
}
const items = onscreen.concat(below.filter((item) => item.rect[1] >= vh)).slice(0, ${MAX_PAGE_ITEMS});
// Counts mutations, so a later probe can tell when the page stops changing.
if (!window.__t3Mutations) {
  window.__t3Mutations = { count: 0 };
  try { new MutationObserver((list) => { window.__t3Mutations.count += list.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); } catch (e) {}
}
return JSON.stringify({ url: location.href, title: document.title, innerWidth: vw, innerHeight: vh, outerWidth: outerWidth, outerHeight: outerHeight,
  items, truncated: onscreen.length + below.length > items.length });
})()`;

/** What a page action does. Points are in the page's CSS pixels. */
export type PageOperation =
  | {
      readonly op: "click";
      readonly id?: string;
      readonly x?: number;
      readonly y?: number;
      readonly button: "left" | "right" | "middle";
      readonly clickCount: number;
    }
  | { readonly op: "type"; readonly id?: string; readonly text: string; readonly replace: boolean }
  | {
      readonly op: "key";
      readonly id?: string;
      readonly key: string;
      readonly modifiers: ReadonlyArray<string>;
    }
  | {
      readonly op: "scroll";
      readonly id?: string;
      readonly x?: number;
      readonly y?: number;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | { readonly op: "reveal"; readonly id: string }
  | { readonly op: "focus"; readonly id: string }
  | { readonly op: "probe" };

/**
 * Keys the page script gives their usual effect. A script's other key events reach the page's own
 * handlers but never move the caret or scroll, so those keys go to the browser as real key events.
 */
export const PAGE_KEYS: ReadonlySet<string> = new Set([
  "return",
  "enter",
  "tab",
  "space",
  "backspace",
  "delete",
  "forwarddelete",
  "escape",
  "esc",
]);

/** What a page action reports. `rect` is the element afterwards, for a pointer click there. */
export interface PageReport {
  readonly done: string;
  readonly rect?: readonly [number, number, number, number];
  readonly url?: string;
  readonly ready?: string;
  readonly mutations?: number;
}

/**
 * Does one operation in the page: clicks with the pointer and mouse events a page listens for,
 * types through the editing commands frameworks see as typing, and gives keys their usual effect
 * (Return submits, Tab moves focus), since a script's key events alone do nothing.
 */
export const pageActJs = (operation: PageOperation) => `(() => {
${PAGE_PRELUDE}
const input = ${JSON.stringify(operation)};
if (input.op === 'probe') {
  return JSON.stringify({ done: 'probe', ready: document.readyState, mutations: window.__t3Mutations ? window.__t3Mutations.count : -1, url: location.href });
}
let found = input.id !== undefined ? findRef(input.id) : input.x !== undefined ? deepAt(input.x, input.y) : null;
if (!found && input.id === undefined && input.x === undefined) { const a = document.activeElement; found = a ? [a, 0, 0] : [document.body, 0, 0]; }
if (!found) return JSON.stringify({ error: input.id !== undefined ? 'gone' : 'nothing' });
let [el, ox, oy] = found;
// Inside a same-origin frame the active element is the frame's own.
for (let i = 0; el && el.tagName === 'IFRAME' && i < 5; i++) { let d = null; try { d = el.contentDocument; } catch (e) {} if (!d || !d.activeElement) break; const r = el.getBoundingClientRect(); ox += r.left; oy += r.top; el = d.activeElement; }
const win = el.ownerDocument.defaultView || window;
function reveal() {
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.left < 0 || r.bottom > win.innerHeight || r.right > win.innerWidth) el.scrollIntoView({ block: 'center', inline: 'center' });
}
function center() { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }
function mouse(type, button, detail) {
  const [cx, cy] = center();
  const init = { bubbles: true, cancelable: true, composed: true, view: win, clientX: cx, clientY: cy, button, buttons: type.endsWith('down') ? 1 << button : 0, detail };
  if (type.startsWith('pointer')) el.dispatchEvent(new win.PointerEvent(type, Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, init)));
  else el.dispatchEvent(new win.MouseEvent(type, init));
}
function focusable(node) {
  return node.matches && node.matches('a[href],button,input,select,textarea,[tabindex],[contenteditable]') && !node.disabled && node.tabIndex >= 0 && node.getClientRects().length > 0;
}
function textTarget(node) { return node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.isContentEditable; }
function setValue(node, value) {
  const proto = node.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(node, value);
  node.dispatchEvent(new win.InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  node.dispatchEvent(new win.Event('change', { bubbles: true }));
}
function insert(text) {
  const doc = el.ownerDocument;
  if (el.tagName === 'SELECT') {
    const wanted = text.trim().toLowerCase();
    const option = Array.from(el.options).find((o) => o.text.trim().toLowerCase() === wanted || o.value.toLowerCase() === wanted) ||
      Array.from(el.options).find((o) => o.text.trim().toLowerCase().includes(wanted));
    if (!option) return 'no-option';
    el.value = option.value;
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    el.dispatchEvent(new win.Event('change', { bubbles: true }));
    return 'dom-select';
  }
  const before = el.isContentEditable ? el.textContent : el.value;
  let ok = false;
  try { ok = doc.execCommand('insertText', false, text); } catch (e) {}
  const after = el.isContentEditable ? el.textContent : el.value;
  if (ok && after !== before) return 'dom-insert';
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
    const start = el.selectionStart == null ? el.value.length : el.selectionStart;
    const end = el.selectionEnd == null ? el.value.length : el.selectionEnd;
    setValue(el, el.value.slice(0, start) + text + el.value.slice(end));
    return 'dom-set-value';
  }
  return 'dom-insert-failed';
}
function caretToEnd() {
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') { try { const n = el.value.length; el.setSelectionRange(n, n); } catch (e) {} return; }
  if (!el.isContentEditable) return;
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el); range.collapse(false);
  const sel = win.getSelection(); sel.removeAllRanges(); sel.addRange(range);
}
function selectAll() {
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') { try { el.select(); } catch (e) {} return; }
  const doc = el.ownerDocument, range = doc.createRange();
  range.selectNodeContents(el.isContentEditable ? el : doc.body);
  const sel = win.getSelection(); sel.removeAllRanges(); sel.addRange(range);
}
const KEYS = { return: ['Enter', 'Enter', 13], enter: ['Enter', 'Enter', 13], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  space: [' ', 'Space', 32], delete: ['Backspace', 'Backspace', 8], backspace: ['Backspace', 'Backspace', 8], forwarddelete: ['Delete', 'Delete', 46],
  up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40], left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34] };
function press(name, modifiers) {
  const known = KEYS[name.toLowerCase()] || (name.length === 1 ? [name, 'Key' + name.toUpperCase(), name.toUpperCase().charCodeAt(0)] : null);
  if (!known) return 'unknown-key';
  const [key, code, keyCode] = known;
  const init = { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true,
    metaKey: modifiers.includes('cmd'), ctrlKey: modifiers.includes('ctrl'), altKey: modifiers.includes('alt'), shiftKey: modifiers.includes('shift') };
  const target = el;
  const allowed = target.dispatchEvent(new win.KeyboardEvent('keydown', init));
  if (key.length === 1 && !init.metaKey && !init.ctrlKey) target.dispatchEvent(new win.KeyboardEvent('keypress', init));
  let effect = 'dom-key';
  if (allowed) {
    if ((init.metaKey || init.ctrlKey) && key.toLowerCase() === 'a') { selectAll(); effect = 'dom-select-all'; }
    else if (key === 'Enter') {
      if (target.tagName === 'INPUT' && target.form) { target.form.requestSubmit ? target.form.requestSubmit() : target.form.submit(); effect = 'dom-submit'; }
      else if (target.tagName === 'TEXTAREA' || target.isContentEditable) { insert('\\n'); effect = 'dom-newline'; }
      else if (target.tagName === 'A' || target.tagName === 'BUTTON' || target.getAttribute('role') === 'button' || target.getAttribute('role') === 'link') { target.click(); effect = 'dom-activate'; }
    } else if (key === ' ' && !textTarget(target)) { target.click(); effect = 'dom-activate'; }
    else if (key === ' ' && textTarget(target)) { insert(' '); effect = 'dom-insert'; }
    else if (key === 'Tab') {
      const doc = target.ownerDocument;
      const all = Array.from(doc.querySelectorAll('a[href],button,input,select,textarea,[tabindex],[contenteditable]')).filter(focusable);
      const at = all.indexOf(target);
      const next = all[(at + (init.shiftKey ? -1 : 1) + all.length) % all.length];
      if (next) { next.focus(); effect = 'dom-focus-next'; }
    } else if (key === 'Backspace') { try { target.ownerDocument.execCommand('delete'); } catch (e) {} effect = 'dom-delete'; }
    else if (key === 'Delete') { try { target.ownerDocument.execCommand('forwardDelete'); } catch (e) {} effect = 'dom-delete'; }
  }
  target.dispatchEvent(new win.KeyboardEvent('keyup', init));
  return effect;
}
let done = 'dom';
if (input.op === 'reveal') { reveal(); done = 'dom-reveal'; }
else if (input.op === 'focus') { reveal(); try { el.focus(); } catch (e) {} done = el.ownerDocument.activeElement === el ? 'dom-focus' : 'dom-focus-failed'; }
else if (input.op === 'click') {
  if (input.id !== undefined) reveal();
  const button = input.button === 'right' ? 2 : input.button === 'middle' ? 1 : 0;
  for (let n = 1; n <= input.clickCount; n++) {
    mouse('pointerover', button, n); mouse('mouseover', button, n);
    mouse('pointerdown', button, n); mouse('mousedown', button, n);
    if (n === 1 && focusable(el)) el.focus();
    mouse('pointerup', button, n); mouse('mouseup', button, n);
    if (button === 0) el.click(); else if (button === 2) mouse('contextmenu', button, n); else mouse('auxclick', button, n);
  }
  if (input.clickCount === 2) mouse('dblclick', button, 2);
  done = 'dom-click:' + (el.tagName || '').toLowerCase();
} else if (input.op === 'type') {
  if (input.id !== undefined) reveal();
  if (el.ownerDocument.activeElement !== el) {
    try { el.focus(); } catch (e) {}
    // Text typed into a box that wasn't in use goes at its end, as after clicking past the text.
    if (!input.replace) caretToEnd();
  }
  if (input.replace && el.tagName !== 'SELECT') selectAll();
  const parts = input.text.split('\\n');
  const results = [];
  parts.forEach((part, i) => {
    if (part !== '') results.push(insert(part));
    if (i < parts.length - 1) results.push(press('return', []));
  });
  done = results.includes('no-option') ? 'no-option' : results.includes('dom-insert-failed') ? 'dom-insert-failed' : results[0] || 'dom-insert';
} else if (input.op === 'key') {
  done = press(input.key, input.modifiers);
} else if (input.op === 'scroll') {
  if (input.id !== undefined) { reveal(); done = 'dom-reveal'; }
  else {
    let node = el;
    while (node && node !== el.ownerDocument.documentElement) {
      const s = win.getComputedStyle(node);
      if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) break;
      node = node.parentElement;
    }
    const target = node && node !== el.ownerDocument.documentElement ? node : el.ownerDocument.scrollingElement || el.ownerDocument.documentElement;
    target.scrollBy({ left: input.deltaX * 40, top: input.deltaY * 40, behavior: 'instant' });
    done = 'dom-scroll';
  }
}
const r = el.isConnected ? el.getBoundingClientRect() : null;
return JSON.stringify({ done, rect: r ? [r.left + ox, r.top + oy, r.width, r.height] : undefined, url: location.href });
})()`;

/** Runs page JavaScript in the browser's front tab through its scripting. */
export const browserScript = (app: string, kind: BrowserKind, javascript: string) => `
const input = ${JSON.stringify({ app, kind, javascript })};
// Not named run: osascript calls a top-level run() again as its handler, outside the try.
function readTab() {
  const browser = Application(input.app);
  if (!browser.running()) return { error: 'not_running' };
  if (browser.windows.length === 0) return { error: 'no_window' };
  const value = input.kind === 'safari'
    ? browser.doJavaScript(input.javascript, { in: browser.windows[0].currentTab })
    : browser.windows[0].activeTab.execute({ javascript: input.javascript });
  return { ok: true, value: value === undefined || value === null ? '' : String(value) };
}
let result;
try { result = readTab(); } catch (e) { result = { error: 'script', message: String(e), number: e.errorNumber === undefined ? null : e.errorNumber }; }
JSON.stringify(result);`;

/** Why a browser would not run a page script. */
export type BrowserRefusal = "scripting_off" | "not_authorized" | "no_window" | "failed";

/** Reads a browser script's reply: the page script's value, or why it didn't run. */
export const parseBrowserReply = (
  text: string,
): Result.Result<string, { readonly refusal: BrowserRefusal; readonly message: string }> => {
  try {
    const reply = JSON.parse(text) as {
      readonly ok?: boolean;
      readonly value?: string;
      readonly error?: string;
      readonly message?: string;
      readonly number?: number | null;
    };
    if (reply.ok === true) return Result.succeed(reply.value ?? "");
    const message = reply.message ?? reply.error ?? "unknown";
    if (reply.error === "not_running" || reply.error === "no_window") {
      return Result.fail({ refusal: "no_window", message });
    }
    if (/Allow JavaScript from Apple Events/i.test(message)) {
      return Result.fail({ refusal: "scripting_off", message });
    }
    if (
      reply.number === -1743 ||
      /not authori[sz]ed|Not allowed to send Apple events/i.test(message)
    ) {
      return Result.fail({ refusal: "not_authorized", message });
    }
    return Result.fail({ refusal: "failed", message });
  } catch {
    return Result.fail({ refusal: "failed", message: "The browser answered unreadably." });
  }
};

/** Reads the page snapshot script's JSON. */
export const parsePageSnapshot = (text: string): Result.Result<PageSnapshot, string> => {
  try {
    const page = JSON.parse(text) as PageSnapshot;
    if (!Array.isArray(page.items)) return Result.fail("The page answered unreadably.");
    return Result.succeed(page);
  } catch {
    return Result.fail("The page answered unreadably.");
  }
};

/** Reads a page action's JSON, or why it found nothing to act on. */
export const parsePageReport = (
  text: string,
  ref: string | undefined,
): Result.Result<PageReport, string> => {
  try {
    const report = JSON.parse(text) as PageReport & { readonly error?: string };
    if (report.error === "gone") {
      return Result.fail(
        `${ref ?? "That element"} is no longer on the page. Take a new screenshot and use a ref from its elements.`,
      );
    }
    if (report.error === "nothing") return Result.fail("Nothing on the page is at that point.");
    if (typeof report.done !== "string") return Result.fail("The page answered unreadably.");
    return Result.succeed(report);
  } catch {
    return Result.fail("The page answered unreadably.");
  }
};
