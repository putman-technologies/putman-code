import type { RuntimeMode } from "@t3tools/contracts";

export type AccessDialStop = "ask" | "auto" | "full";

export const ACCESS_DIAL_STOPS: ReadonlyArray<AccessDialStop> = ["ask", "auto", "full"];

/** The knob's angle at each stop, in degrees from straight up. */
export const ACCESS_DIAL_ANGLE: Record<AccessDialStop, number> = { ask: -120, auto: 0, full: 120 };

// "Auto" covers both modes that approve routine work; the provider's own auto mode comes first.
const STOP_MODES: Record<AccessDialStop, ReadonlyArray<RuntimeMode>> = {
  ask: ["approval-required"],
  auto: ["auto", "auto-accept-edits"],
  full: ["full-access"],
};

export interface AccessDialModeOption {
  readonly mode: RuntimeMode;
  readonly disabledReason?: string;
}

export interface AccessDialStopState {
  readonly stop: AccessDialStop;
  /** The mode choosing this stop sets. */
  readonly mode: RuntimeMode;
  readonly selected: boolean;
  readonly disabledReason: string | null;
}

export function accessDialStopOf(mode: RuntimeMode): AccessDialStop {
  return ACCESS_DIAL_STOPS.find((stop) => STOP_MODES[stop].includes(mode)) ?? "ask";
}

/**
 * The dial's stops for the modes the composer offers, so both set the same thread setting. A stop
 * none of whose modes the provider supports is left out; one whose modes are all refused stays,
 * disabled with the first reason.
 */
export function resolveAccessDialStops(
  options: ReadonlyArray<AccessDialModeOption>,
  current: RuntimeMode,
): ReadonlyArray<AccessDialStopState> {
  const currentStop = accessDialStopOf(current);
  return ACCESS_DIAL_STOPS.flatMap((stop) => {
    const candidates = STOP_MODES[stop].flatMap((mode) => {
      const option = options.find((entry) => entry.mode === mode);
      return option ? [option] : [];
    });
    if (candidates.length === 0) return [];
    const selected = stop === currentStop;
    // The current mode stays the stop's mode, so choosing its stop again changes nothing.
    const option =
      (selected ? candidates.find((entry) => entry.mode === current) : undefined) ??
      candidates.find((entry) => entry.disabledReason === undefined) ??
      candidates[0]!;
    return [
      {
        stop,
        mode: option.mode,
        selected,
        disabledReason: option.disabledReason ?? null,
      },
    ];
  });
}

/** The next stop a click on the dial turns to, skipping refused ones and wrapping around. */
export function nextAccessDialStop(
  stops: ReadonlyArray<AccessDialStopState>,
): AccessDialStopState | null {
  const start = stops.findIndex((stop) => stop.selected);
  for (let step = 1; step <= stops.length; step++) {
    const candidate = stops[(start + step) % stops.length]!;
    if (candidate.selected) return null;
    if (candidate.disabledReason === null) return candidate;
  }
  return null;
}
