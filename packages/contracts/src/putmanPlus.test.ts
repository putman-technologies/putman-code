import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { PutmanPlusChange, putmanPlusValueBytes } from "./putmanPlus.ts";

const utf8 = (value: string) => new TextEncoder().encode(value).length;

describe("putmanPlusValueBytes", () => {
  it.each([
    ["ascii", "plain text"],
    ["two-byte", "é ñ ß"],
    ["three-byte", "€ 日本"],
    ["surrogate pair", "emoji 😀 here"],
    ["lone high surrogate", "a\uD800b"],
    ["lone low surrogate", "a\uDC00b"],
    ["high surrogate at the end", "end\uD83D"],
  ])("matches a UTF-8 encoder for %s", (_name, value) => {
    expect(putmanPlusValueBytes(value)).toBe(utf8(value));
  });
});

describe("PutmanPlusChange", () => {
  const change = (value: string) => ({ collection: "setting", id: "x", value, changedAt: 1 });
  const decode = Schema.decodeUnknownExit(PutmanPlusChange);

  it("rejects unpaired surrogates, which only a malformed client sends", () => {
    expect(decode(change("a\uD800b"))._tag).toBe("Failure");
    expect(decode(change("😀"))._tag).toBe("Success");
    // JSON.stringify escapes them, so real values stay valid.
    expect(decode(change(JSON.stringify("a\uD800b")))._tag).toBe("Success");
  });
});
