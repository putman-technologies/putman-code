import { useAtomValue } from "@effect/atom-react";
import { environmentPresentationLabel } from "@t3tools/client-runtime/connection";
import {
  type EnvironmentId,
  type HostResourcesSnapshot,
  type HostTelemetrySample,
  resolveEnvironmentMachineKind,
  worstHostPressureLevel,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { use, useState, useSyncExternalStore } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { environmentHostPressureAtom, environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { HiddenThreadContext } from "../chat/backgroundThread";
import { percentOf } from "../chat/ThreadDetailsMachineLoad.logic";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  dotsForNetwork,
  dotsForShare,
  formatDiskFree,
  formatMemoryValue,
  formatNetworkValue,
  pressureTone,
  type PressureTone,
  readServerCard,
  resolveOverflowStatus,
  SERVER_CARD_DOTS,
  serverCardChoices,
} from "./serverCard.logic";
import { StatusPanelParts } from "./StatusPanelParts";

const IDLE_TELEMETRY_ATOM = Atom.make(AsyncResult.initial<HostTelemetrySample, never>()).pipe(
  Atom.withLabel("status-panel:server:idle-telemetry"),
);
const IDLE_RESOURCES_ATOM = Atom.make(AsyncResult.initial<HostResourcesSnapshot, never>()).pipe(
  Atom.withLabel("status-panel:server:idle-resources"),
);

function subscribeDocumentVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

const readDocumentVisible = () =>
  typeof document === "undefined" || document.visibilityState !== "hidden";
const readServerDocumentVisible = () => true;

/**
 * Live CPU, memory, disk and network for the thread's machine and the machines linked to it,
 * with whether new work overflows to one of them.
 */
export function StatusServerCard(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const presentationById = useAtomValue(environmentPresentations.presentationsAtom);
  const linkedNames = useLinkedEnvironments(props.environmentId);
  const choices = serverCardChoices({
    home: props.environmentId,
    linked: linkedNames.keys(),
    describe: (environmentId) => {
      const presentation = presentationById.get(environmentId);
      return presentation === undefined
        ? undefined
        : {
            connected: presentation.connection.phase === "connected",
            machine: resolveEnvironmentMachineKind(presentation.serverConfig),
          };
    },
  });
  const [chosen, setChosen] = useState<EnvironmentId>(props.environmentId);
  const shownId = choices.includes(chosen) ? chosen : props.environmentId;
  const nameOf = (environmentId: EnvironmentId) => {
    const linkedName = linkedNames.get(environmentId);
    if (linkedName !== undefined) return linkedName;
    const presentation = presentationById.get(environmentId);
    return presentation ? environmentPresentationLabel(presentation) : gt`This server`;
  };
  const overflowEnvironmentId = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.overflowEnvironmentId,
  );
  const homePressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(props.environmentId),
  );
  const overflow = resolveOverflowStatus({
    overflowEnvironmentId,
    linkedNames,
    pressure: homePressure,
  });

  return (
    <StatusPanelParts.Section aria-labelledby="status-server-heading">
      <StatusPanelParts.Heading
        id="status-server-heading"
        title={gt`Server`}
        detail={shownId === props.environmentId ? gt`this thread` : gt`linked`}
      />
      <StatusPanelParts.Card>
        {choices.length > 1 ? (
          <div className="mb-2.5 *:w-full *:*:flex-1">
            <ToggleGroup
              aria-label={gt`Server`}
              value={[shownId]}
              onValueChange={(values) => {
                const next = choices.find((environmentId) => environmentId === values[0]);
                if (next !== undefined) setChosen(next);
              }}
            >
              {choices.map((environmentId) => (
                <ToggleGroupItem key={environmentId} value={environmentId}>
                  <span className="truncate">{nameOf(environmentId)}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        ) : (
          <div className="mb-1.5 truncate text-xs text-foreground">{nameOf(shownId)}</div>
        )}
        <ServerGauges key={shownId} environmentId={shownId} />
        {overflow.kind !== "off" ? (
          <div className="mt-2 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                overflow.kind === "sending" ? "bg-warning" : "bg-success",
              )}
            />
            <span className="truncate">
              {overflow.kind === "sending"
                ? gt`Busy here, new work goes to ${{ target: overflow.target }}`
                : gt`Overflow to ${{ target: overflow.target }} is on`}
            </span>
          </div>
        ) : linkedNames.size > 0 ? (
          <div className="mt-2 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
            <span className="truncate">{gt`Overflow is off`}</span>
          </div>
        ) : null}
      </StatusPanelParts.Card>
    </StatusPanelParts.Section>
  );
}

function ServerGauges(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const hiddenThread = use(HiddenThreadContext);
  const documentVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    readDocumentVisible,
    readServerDocumentVisible,
  );
  const presentation = useAtomValue(environmentPresentations.presentationsAtom, (presentations) =>
    presentations.get(props.environmentId),
  );
  const connected = presentation?.connection.phase === "connected";
  const streams = presentation?.serverConfig?.environment.capabilities.hostTelemetry === true;
  const active = connected && !hiddenThread && documentVisible;
  // Servers that stream send network too; older ones answer the polled snapshot without it.
  const streamed = useAtomValue(
    active && streams
      ? serverEnvironment.hostTelemetry({ environmentId: props.environmentId, input: {} })
      : IDLE_TELEMETRY_ATOM,
  );
  const polled = useAtomValue(
    active && !streams
      ? serverEnvironment.liveHostResources({ environmentId: props.environmentId, input: {} })
      : IDLE_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(props.environmentId),
  );
  const sample =
    streams && AsyncResult.isSuccess(streamed)
      ? streamed.value
      : !streams && AsyncResult.isSuccess(polled)
        ? { resources: polled.value, network: null }
        : null;

  if (!connected || sample === null) {
    return (
      <p className="py-1 text-xs text-muted-foreground">
        {connected ? gt`Reading the server…` : gt`Not connected`}
      </p>
    );
  }
  const reading = readServerCard(sample.resources, sample.network);
  const cpuTone =
    pressure === undefined
      ? null
      : pressureTone(worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" }));
  return (
    <div className="flex flex-col">
      <GaugeRow
        label={gt({ context: "server gauge label, keep short" })`CPU`}
        dots={reading.cpu.share === null ? 0 : dotsForShare(reading.cpu.share)}
        tone={cpuTone}
        value={reading.cpu.share === null ? gt`n/a` : `${percentOf(reading.cpu.share)}%`}
      />
      {reading.memory ? (
        <GaugeRow
          label={gt({ context: "server gauge label for memory, keep short" })`RAM`}
          dots={dotsForShare(reading.memory.usedBytes / reading.memory.totalBytes)}
          tone={pressureTone(pressure?.memory)}
          value={formatMemoryValue(reading.memory.usedBytes, reading.memory.totalBytes)}
        />
      ) : null}
      {reading.disk ? (
        <GaugeRow
          label={gt({ context: "server gauge label, keep short" })`DISK`}
          dots={dotsForShare(reading.disk.usedShare)}
          tone={pressureTone(pressure?.disk)}
          value={gt`${{ free: formatDiskFree(reading.disk.freeBytes) }} free`}
        />
      ) : null}
      {reading.network ? (
        <GaugeRow
          label={gt({ context: "server gauge label for network, keep short" })`NET`}
          dots={dotsForNetwork(reading.network)}
          tone={null}
          value={formatNetworkValue(reading.network)}
        />
      ) : null}
    </div>
  );
}

function GaugeRow(props: {
  readonly label: string;
  readonly dots: number;
  readonly tone: PressureTone;
  readonly value: string;
}) {
  return (
    <div className="grid grid-cols-[42px_1fr_auto] items-center gap-2 py-0.75 font-mono text-2xs text-muted-foreground">
      <span>{props.label}</span>
      <span aria-hidden className="flex gap-0.75">
        {Array.from({ length: SERVER_CARD_DOTS }, (_, index) => (
          <span
            key={index}
            className={cn(
              "size-1.25 rounded-full",
              index >= props.dots
                ? "bg-border"
                : props.tone === "error"
                  ? "bg-destructive"
                  : props.tone === "warning"
                    ? "bg-warning"
                    : "bg-primary",
            )}
          />
        ))}
      </span>
      <span
        className={cn(
          "truncate tabular-nums",
          props.tone === "error"
            ? "text-error-foreground"
            : props.tone === "warning"
              ? "text-warning-foreground"
              : "text-foreground/80",
        )}
      >
        {props.value}
      </span>
    </div>
  );
}
