/**
 * Second Brain note syntax: `[[Note title]]`, `[[Note title|label]]`, `[[chat:<thread id>]]`,
 * `[[file:<saved file name>]]` and `#tags`. Code spans, fenced code and Markdown link
 * destinations are left alone, so a URL fragment or a snippet never becomes a link.
 */
export type SecondBrainLinkKind = "note" | "chat" | "file" | "tag";

export interface SecondBrainLink {
  readonly kind: SecondBrainLinkKind;
  /** The note title, thread id, file name or tag as written. */
  readonly target: string;
}

export type SecondBrainSegment =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "link";
      readonly text: string;
      readonly link: SecondBrainLink;
      readonly alias: string | null;
      readonly anchor: string | null;
    };

const SECOND_BRAIN_TITLE_MAX_LENGTH = 200;

const fence = /^ {0,3}(`{3,}|~{3,})/;
const inline =
  /(`+)[\s\S]*?\1|\]\([^)\s]*\)|\[\[([^[\]\n]+)\]\]|(?<![\p{L}\p{N}_&/#\\?=:.-])#([\p{L}\p{N}_](?:[\p{L}\p{N}_/-]*[\p{L}\p{N}_])?)/gu;

function wikilink(
  inner: string,
): Omit<Extract<SecondBrainSegment, { type: "link" }>, "text"> | null {
  const bar = inner.indexOf("|");
  const target = (bar < 0 ? inner : inner.slice(0, bar)).trim();
  const alias = bar < 0 ? null : inner.slice(bar + 1).trim() || null;
  const scheme = /^(chat|file):(.*)$/i.exec(target);
  if (scheme) {
    const value = scheme[2]!.trim();
    if (!value) return null;
    return {
      type: "link",
      link: { kind: scheme[1]!.toLowerCase() === "chat" ? "chat" : "file", target: value },
      alias,
      anchor: null,
    };
  }
  const hash = target.indexOf("#");
  const title = (hash < 0 ? target : target.slice(0, hash)).trim();
  if (!title) return null;
  return {
    type: "link",
    link: { kind: "note", target: title },
    alias,
    anchor: hash < 0 ? null : target.slice(hash + 1).trim() || null,
  };
}

function scanInline(text: string, out: SecondBrainSegment[]) {
  let last = 0;
  for (const match of text.matchAll(inline)) {
    let segment: SecondBrainSegment | null = null;
    if (match[2] !== undefined) {
      const parsed = wikilink(match[2]);
      if (parsed) segment = { ...parsed, text: match[0] };
    } else if (match[3] !== undefined && !/^\d+$/.test(match[3])) {
      segment = {
        type: "link",
        text: match[0],
        link: { kind: "tag", target: match[3] },
        alias: null,
        anchor: null,
      };
    }
    if (!segment) continue;
    if (match.index > last) pushText(out, text.slice(last, match.index));
    out.push(segment);
    last = match.index + match[0].length;
  }
  if (last < text.length) pushText(out, text.slice(last));
}

function pushText(out: SecondBrainSegment[], text: string) {
  const previous = out.at(-1);
  if (previous?.type === "text") out[out.length - 1] = { type: "text", text: previous.text + text };
  else out.push({ type: "text", text });
}

/** Splits a note into text and links; joining every segment's `text` gives the input back. */
export function parseSecondBrainText(body: string): SecondBrainSegment[] {
  const out: SecondBrainSegment[] = [];
  let prose = "";
  let open: { char: string; length: number } | null = null;
  for (const line of body.split(/(?<=\n)/)) {
    const marker = fence.exec(line)?.[1];
    if (open) {
      pushText(out, line);
      if (marker && marker[0] === open.char && marker.length >= open.length) open = null;
    } else if (marker) {
      scanInline(prose, out);
      prose = "";
      pushText(out, line);
      open = { char: marker[0]!, length: marker.length };
    } else {
      prose += line;
    }
  }
  scanInline(prose, out);
  return out;
}

/** Case- and spacing-insensitive identity for note titles and tags. */
export function secondBrainKey(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Each distinct link in a note, in first-seen order. */
export function secondBrainLinks(body: string): SecondBrainLink[] {
  const seen = new Set<string>();
  const links: SecondBrainLink[] = [];
  for (const segment of parseSecondBrainText(body)) {
    if (segment.type !== "link") continue;
    const { kind, target } = segment.link;
    const key = kind + "\0" + (kind === "note" || kind === "tag" ? secondBrainKey(target) : target);
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(segment.link);
  }
  return links;
}

export function normalizeSecondBrainTitle(title: string): string {
  return title.normalize("NFC").trim().replace(/\s+/g, " ");
}

export type SecondBrainTitleProblem = "empty" | "too-long" | "invalid";

/** Titles must stay linkable: no wikilink syntax, no `chat:`/`file:` prefix, no control characters. */
export function secondBrainTitleProblem(title: string): SecondBrainTitleProblem | null {
  const normalized = normalizeSecondBrainTitle(title);
  if (!normalized) return "empty";
  if (normalized.length > SECOND_BRAIN_TITLE_MAX_LENGTH) return "too-long";
  if (/[[\]|#\p{Cc}]/u.test(normalized) || /^(chat|file):/i.test(normalized)) return "invalid";
  return null;
}

/** Points every `[[from]]` link at `to`, keeping each link's label and heading. */
export function renameSecondBrainNoteLinks(body: string, fromKey: string, to: string): string {
  return parseSecondBrainText(body)
    .map((segment) =>
      segment.type === "link" &&
      segment.link.kind === "note" &&
      secondBrainKey(segment.link.target) === fromKey
        ? `[[${to}${segment.anchor ? "#" + segment.anchor : ""}${segment.alias ? "|" + segment.alias : ""}]]`
        : segment.text,
    )
    .join("");
}

const linkLabel = (label: string) => label.replace(/[[\]|\n]+/g, " ").trim();

export function secondBrainLinkMarkup(link: SecondBrainLink, label?: string): string {
  const text = label === undefined ? "" : linkLabel(label);
  if (link.kind === "tag") return "#" + link.target;
  const target = link.kind === "note" ? link.target : `${link.kind}:${link.target}`;
  return `[[${target}${text && text !== link.target ? "|" + text : ""}]]`;
}
