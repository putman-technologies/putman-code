import type {
  EnvironmentId,
  EnvironmentMachineKind,
  HostNetworkRate,
  HostPressure,
  HostResourcesSnapshot,
} from "@t3tools/contracts";

import { summarizeHostStorage } from "../chat/ThreadDetailsMachineLoad.logic";

export const SERVER_CARD_DOTS = 10;

/** Computers people work at, which never take overflow work, so the card leaves them out. */
const PERSONAL_MACHINES: ReadonlySet<EnvironmentMachineKind> = new Set(["laptop", "desktop"]);

/**
 * The machines the Server card switches between: the thread's own, then each linked server this
 * app is connected to. Live numbers need that connection, and a linked laptop or desktop is left
 * out because it is someone's computer, not a server work can move to.
 */
export function serverCardChoices(input: {
  readonly home: EnvironmentId;
  readonly linked: Iterable<EnvironmentId>;
  readonly describe: (
    environmentId: EnvironmentId,
  ) => { readonly connected: boolean; readonly machine: EnvironmentMachineKind } | undefined;
}): EnvironmentId[] {
  const servers = [...input.linked].filter((environmentId) => {
    if (environmentId === input.home) return false;
    const machine = input.describe(environmentId);
    return machine !== undefined && machine.connected && !PERSONAL_MACHINES.has(machine.machine);
  });
  return [input.home, ...servers];
}

const clampDots = (value: number) => Math.max(0, Math.min(SERVER_CARD_DOTS, Math.round(value)));

/** Filled dots for a share between 0 and 1; any load at all shows at least one. */
export function dotsForShare(share: number): number {
  if (!Number.isFinite(share) || share <= 0) return 0;
  return Math.max(1, clampDots(share * SERVER_CARD_DOTS));
}

/**
 * Network has no ceiling to measure against, so the dots climb by orders of magnitude: none
 * below 1 KB/s, five near 100 KB/s, all ten from about 100 MB/s.
 */
export function dotsForNetwork(rate: HostNetworkRate): number {
  const kilobytes = (rate.receiveBytesPerSecond + rate.transmitBytesPerSecond) / 1024;
  return kilobytes < 1 ? 0 : clampDots(2 * Math.log10(kilobytes));
}

export interface ServerCardReading {
  readonly cpu: { readonly share: number | null; readonly count: number };
  readonly memory: { readonly usedBytes: number; readonly totalBytes: number } | null;
  readonly disk: { readonly freeBytes: number; readonly usedShare: number } | null;
  readonly network: HostNetworkRate | null;
}

export function readServerCard(
  resources: HostResourcesSnapshot,
  network: HostNetworkRate | null,
): ServerCardReading {
  const storage = summarizeHostStorage(resources);
  return {
    cpu: { share: resources.cpuUtilization, count: resources.cpuCount },
    memory:
      resources.totalMemoryBytes > 0
        ? {
            usedBytes: resources.totalMemoryBytes - resources.availableMemoryBytes,
            totalBytes: resources.totalMemoryBytes,
          }
        : null,
    disk:
      storage === null
        ? null
        : { freeBytes: storage.primary.freeBytes, usedShare: storage.primary.usedPercent / 100 },
    network,
  };
}

export type PressureTone = "error" | "warning" | null;

export const pressureTone = (level: HostPressure["cpu"] | undefined): PressureTone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

export type OverflowStatus =
  | { readonly kind: "off" }
  | { readonly kind: "on"; readonly target: string }
  | { readonly kind: "sending"; readonly target: string };

/**
 * The overflow line under the gauges. Overflow starts once CPU or memory here is under any
 * pressure, the rule `OverflowRouting` applies on the server; the target's own load decides there.
 */
export function resolveOverflowStatus(input: {
  readonly overflowEnvironmentId: EnvironmentId | null;
  readonly linkedNames: ReadonlyMap<EnvironmentId, string>;
  readonly pressure: Pick<HostPressure, "cpu" | "memory"> | undefined;
}): OverflowStatus {
  const target =
    input.overflowEnvironmentId === null
      ? undefined
      : input.linkedNames.get(input.overflowEnvironmentId);
  if (target === undefined) return { kind: "off" };
  const busy =
    input.pressure !== undefined &&
    (input.pressure.cpu !== "none" || input.pressure.memory !== "none");
  return busy ? { kind: "sending", target } : { kind: "on", target };
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** One unit for several byte counts, picked by the largest, so "38 / 64 GB" reads at a glance. */
function sharedByteUnit(values: ReadonlyArray<number>): {
  readonly divisor: number;
  readonly unit: (typeof BYTE_UNITS)[number];
} {
  const largest = Math.max(0, ...values);
  let index = 0;
  while (index < BYTE_UNITS.length - 1 && largest >= 1024 ** (index + 1)) index += 1;
  return { divisor: 1024 ** index, unit: BYTE_UNITS[index]! };
}

/** One decimal below ten, whole numbers above, as the gauges have little room. */
function formatInUnit(value: number, divisor: number): string {
  const scaled = value / divisor;
  return scaled < 10 && divisor > 1 ? scaled.toFixed(1) : Math.round(scaled).toString();
}

export function formatMemoryValue(usedBytes: number, totalBytes: number): string {
  const { divisor, unit } = sharedByteUnit([usedBytes, totalBytes]);
  return `${formatInUnit(usedBytes, divisor)} / ${formatInUnit(totalBytes, divisor)} ${unit}`;
}

export function formatNetworkValue(rate: HostNetworkRate): string {
  const { divisor, unit } = sharedByteUnit([
    rate.receiveBytesPerSecond,
    rate.transmitBytesPerSecond,
  ]);
  return `↓${formatInUnit(rate.receiveBytesPerSecond, divisor)} ↑${formatInUnit(rate.transmitBytesPerSecond, divisor)} ${unit}/s`;
}

export function formatDiskFree(freeBytes: number): string {
  const { divisor, unit } = sharedByteUnit([freeBytes]);
  return `${formatInUnit(freeBytes, divisor)} ${unit}`;
}
