import { describe, expect, it } from "vite-plus/test";

import {
  ACCESS_DIAL_ANGLE,
  accessDialStopOf,
  nextAccessDialStop,
  resolveAccessDialStops,
} from "./accessDial.logic";

const ALL = [
  { mode: "approval-required" as const },
  { mode: "auto-accept-edits" as const },
  { mode: "auto" as const },
  { mode: "full-access" as const },
];

describe("accessDialStopOf", () => {
  it("puts both routine-approving modes on the Auto stop", () => {
    expect(accessDialStopOf("approval-required")).toBe("ask");
    expect(accessDialStopOf("auto")).toBe("auto");
    expect(accessDialStopOf("auto-accept-edits")).toBe("auto");
    expect(accessDialStopOf("full-access")).toBe("full");
  });

  it("turns the knob to the mockup's three angles", () => {
    expect(ACCESS_DIAL_ANGLE).toEqual({ ask: -120, auto: 0, full: 120 });
  });
});

describe("resolveAccessDialStops", () => {
  it("offers three stops and prefers the provider's own auto mode", () => {
    const stops = resolveAccessDialStops(ALL, "approval-required");
    expect(stops.map((stop) => [stop.stop, stop.mode, stop.selected])).toEqual([
      ["ask", "approval-required", true],
      ["auto", "auto", false],
      ["full", "full-access", false],
    ]);
  });

  it("keeps a thread's auto-accept-edits mode as its stop's mode", () => {
    const auto = resolveAccessDialStops(ALL, "auto-accept-edits").find(
      (stop) => stop.stop === "auto",
    );
    expect(auto).toMatchObject({ mode: "auto-accept-edits", selected: true });
  });

  it("falls back to auto-accept-edits where the provider has no auto mode", () => {
    const stops = resolveAccessDialStops(
      ALL.filter((option) => option.mode !== "auto"),
      "approval-required",
    );
    expect(stops.find((stop) => stop.stop === "auto")?.mode).toBe("auto-accept-edits");
  });

  it("leaves out a stop the provider cannot run at all", () => {
    const stops = resolveAccessDialStops(
      [{ mode: "approval-required" }, { mode: "full-access" }],
      "full-access",
    );
    expect(stops.map((stop) => stop.stop)).toEqual(["ask", "full"]);
  });

  it("keeps a refused stop, disabled with the composer's reason", () => {
    const stops = resolveAccessDialStops(
      [
        { mode: "approval-required" },
        { mode: "auto" },
        { mode: "full-access", disabledReason: "Acme limits threads to Auto." },
      ],
      "auto",
    );
    expect(stops.find((stop) => stop.stop === "full")).toMatchObject({
      disabledReason: "Acme limits threads to Auto.",
      selected: false,
    });
  });
});

describe("nextAccessDialStop", () => {
  it("turns to the next stop and wraps around", () => {
    expect(nextAccessDialStop(resolveAccessDialStops(ALL, "approval-required"))?.stop).toBe("auto");
    expect(nextAccessDialStop(resolveAccessDialStops(ALL, "full-access"))?.stop).toBe("ask");
  });

  it("skips a refused stop", () => {
    const stops = resolveAccessDialStops(
      [
        { mode: "approval-required" },
        { mode: "auto", disabledReason: "Not in this folder." },
        { mode: "full-access" },
      ],
      "approval-required",
    );
    expect(nextAccessDialStop(stops)?.stop).toBe("full");
  });

  it("has nowhere to turn when every other stop is refused", () => {
    const stops = resolveAccessDialStops(
      [
        { mode: "approval-required" },
        { mode: "full-access", disabledReason: "Acme limits threads to Supervised." },
      ],
      "approval-required",
    );
    expect(nextAccessDialStop(stops)).toBeNull();
  });
});
