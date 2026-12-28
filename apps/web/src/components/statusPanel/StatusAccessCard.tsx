import type { EnvironmentId, ProviderInstanceId, RuntimeMode } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { useManagedPolicy } from "~/state/managedPolicy";
import { runtimeModeLimitsTarget, useProviderRuntimeModeLimits } from "~/state/runtimeModeLimits";
import { resolveCompatibleRuntimeMode, resolveRuntimeModeOptions } from "../chat/runtimeModeConfig";
import {
  ACCESS_DIAL_ANGLE,
  nextAccessDialStop,
  resolveAccessDialStops,
  type AccessDialStop,
} from "./accessDial.logic";
import { StatusPanelParts } from "./StatusPanelParts";

const DIAL_CENTER = 46;
const DIAL_RADIUS = 36;
const DIAL_TRACK_START = -135;
const DIAL_TRACK_END = 135;

function dialPoint(angle: number) {
  const radians = (angle * Math.PI) / 180;
  return {
    x: DIAL_CENTER + DIAL_RADIUS * Math.sin(radians),
    y: DIAL_CENTER - DIAL_RADIUS * Math.cos(radians),
  };
}

function dialArc(from: number, to: number) {
  const start = dialPoint(from);
  const end = dialPoint(to);
  const largeArc = to - from > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${DIAL_RADIUS} ${DIAL_RADIUS} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * The thread's permission mode as a three-stop dial. It reads and sets the same runtime mode as
 * the composer's permissions control, with the same options and refusals.
 */
export function StatusAccessCard(props: {
  readonly environmentId: EnvironmentId | null;
  readonly runtimeMode: RuntimeMode;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly cwd: string | null;
  readonly onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { mode, modes } = resolveCompatibleRuntimeMode(
    props.runtimeMode,
    props.supportedRuntimeModes,
  );
  const options = resolveRuntimeModeOptions(
    modes,
    useManagedPolicy(props.environmentId),
    messages,
    useProviderRuntimeModeLimits(
      runtimeModeLimitsTarget(props.environmentId, props.instanceId, props.cwd),
    ),
  );
  const stops = resolveAccessDialStops(options, mode);
  const selected = stops.find((stop) => stop.selected) ?? null;
  const next = nextAccessDialStop(stops);
  const stopLabel = (stop: AccessDialStop) =>
    stop === "ask" ? gt`Ask first` : stop === "auto" ? gt`Auto` : gt`Full access`;
  const modeDetail = (stopMode: RuntimeMode) =>
    stopMode === "approval-required"
      ? gt`Approves each change`
      : stopMode === "auto"
        ? gt`Edits and runs, asks for risky steps`
        : stopMode === "auto-accept-edits"
          ? gt`Edits, asks before other steps`
          : gt`No prompts`;
  const angle = selected ? ACCESS_DIAL_ANGLE[selected.stop] : ACCESS_DIAL_ANGLE.ask;
  const change = (stopMode: RuntimeMode) => {
    if (stopMode !== mode) props.onRuntimeModeChange(stopMode);
  };

  if (stops.length === 0) return null;
  return (
    <StatusPanelParts.Section aria-labelledby="status-access-heading">
      <StatusPanelParts.Heading id="status-access-heading" title={gt`Access`} />
      <div className="flex items-center gap-4">
        <button
          type="button"
          disabled={next === null}
          onClick={() => {
            if (next) change(next.mode);
          }}
          aria-label={
            next
              ? gt`Access: ${{ current: selected ? stopLabel(selected.stop) : "" }}. Turn to ${{ next: stopLabel(next.stop) }}`
              : gt`Access: ${{ current: selected ? stopLabel(selected.stop) : "" }}`
          }
          className="relative size-23 shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
        >
          <svg viewBox="0 0 92 92" aria-hidden className="absolute inset-0 size-full">
            <path
              d={dialArc(DIAL_TRACK_START, DIAL_TRACK_END)}
              fill="none"
              className="stroke-border"
              strokeWidth={3}
              strokeLinecap="round"
            />
            <path
              d={dialArc(DIAL_TRACK_START, angle)}
              fill="none"
              className="stroke-primary"
              strokeWidth={3}
              strokeLinecap="round"
            />
          </svg>
          <span
            aria-hidden
            style={{ transform: `rotate(${angle}deg)` }}
            className="absolute inset-3.5 rounded-full bg-linear-to-b from-accent to-card shadow-lg shadow-primary/15 ring-1 ring-border motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out"
          >
            <span className="absolute top-2.25 left-1/2 h-3.5 w-0.75 -translate-x-1/2 rounded-full bg-primary" />
          </span>
        </button>
        <div className="flex min-w-0 flex-col gap-1" role="group" aria-label={gt`Access`}>
          {stops.map((stop) => (
            <button
              key={stop.stop}
              type="button"
              aria-pressed={stop.selected}
              disabled={stop.disabledReason !== null}
              onClick={() => change(stop.mode)}
              className={cn(
                "flex cursor-pointer flex-col rounded-sm py-0.5 text-start text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                stop.selected
                  ? "font-semibold text-primary"
                  : "text-muted-foreground/80 hover:text-foreground",
              )}
            >
              <span>{stopLabel(stop.stop)}</span>
              <span className="text-2xs font-normal text-muted-foreground">
                {stop.disabledReason ?? modeDetail(stop.mode)}
              </span>
            </button>
          ))}
        </div>
      </div>
    </StatusPanelParts.Section>
  );
}
