import { describe, expect, it } from "vite-plus/test";
import { DESK_IDLE_MS, isUsingPutmanCode, shouldReport } from "./deskPresence.logic";

describe("isUsingPutmanCode", () => {
  const base = { visible: true, focused: true, lastInputAtMs: 1_000, nowMs: 1_000 };

  it("counts a focused, visible window used just now", () => {
    expect(isUsingPutmanCode(base)).toBe(true);
  });

  it("stops counting once another app is in front or the window is hidden", () => {
    expect(isUsingPutmanCode({ ...base, focused: false })).toBe(false);
    expect(isUsingPutmanCode({ ...base, visible: false })).toBe(false);
  });

  it("stops counting after the idle time without input", () => {
    expect(isUsingPutmanCode({ ...base, nowMs: base.lastInputAtMs + DESK_IDLE_MS - 1 })).toBe(true);
    expect(isUsingPutmanCode({ ...base, nowMs: base.lastInputAtMs + DESK_IDLE_MS })).toBe(false);
  });
});

describe("shouldReport", () => {
  it("repeats while in use and reports going idle once", () => {
    expect(shouldReport(true, true)).toBe(true);
    expect(shouldReport(true, null)).toBe(true);
    expect(shouldReport(false, true)).toBe(true);
    expect(shouldReport(false, null)).toBe(true);
    expect(shouldReport(false, false)).toBe(false);
  });
});
