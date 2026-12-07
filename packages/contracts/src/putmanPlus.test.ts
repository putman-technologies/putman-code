import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  PutmanPlusChange,
  PutmanPlusPushRequest,
  putmanPlusValueBytes,
  putmanPlusWireBytes,
} from "./putmanPlus.ts";

const utf8 = (value: string) => new TextEncoder().encode(value).length;
const decodePush = Schema.decodeUnknownExit(PutmanPlusPushRequest);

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
  });

  it("accepts a setting holding an unpaired surrogate after a real request round trip", () => {
    // Apps send each value as JSON text inside a JSON body, as putmanPlusSync does.
    const value = JSON.stringify("a\uD800b");
    const received = JSON.parse(
      JSON.stringify({ deviceId: "device-aaaaaaaa", changes: [change(value)] }),
    ) as { changes: unknown[] };
    expect(decodePush(received)._tag).toBe("Success");
    expect(JSON.parse((received.changes[0] as { value: string }).value)).toBe("a\uD800b");
  });
});

describe("putmanPlusWireBytes", () => {
  it("counts the escaping a JSON body gets twice on its way into a Lambda event", () => {
    // One backslash is two in the HTTP body and four in the event; its quotes add six more.
    expect(putmanPlusWireBytes("\\")).toBe(10);
    expect(putmanPlusWireBytes("\\".repeat(65_536))).toBeGreaterThan(4 * 65_536);
    expect(putmanPlusWireBytes({ a: 1 })).toBe(JSON.stringify(JSON.stringify({ a: 1 })).length);
  });
});
