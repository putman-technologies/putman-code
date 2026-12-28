import type { HostNetworkRate, HostTelemetrySample } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as HostResources from "./HostResources.ts";

export const HOST_TELEMETRY_INTERVAL = Duration.seconds(5);

/**
 * Live host load for a client's status view: the host resources snapshot plus network throughput,
 * sampled only while someone listens.
 */
export class HostTelemetry extends Context.Service<
  HostTelemetry,
  {
    /** The first sample at once, then one every `HOST_TELEMETRY_INTERVAL`. */
    readonly samples: Stream.Stream<HostTelemetrySample>;
  }
>()("t3/resourceTelemetry/HostTelemetry") {}

export interface NetworkCounters {
  readonly at: number;
  readonly receivedBytes: number;
  readonly transmittedBytes: number;
}

// Tunnels, bridges and container links carry bytes an uplink also counts, so only uplinks add up.
const VIRTUAL_INTERFACE =
  /^(lo|veth|docker|br-|virbr|vnet|tailscale|tun|tap|wg|zt|cni|flannel|cali|kube|lxc|lxd)/;

/** Bytes received and sent so far by the host's own interfaces, from Linux `/proc/net/dev`. */
export function parseLinuxNetworkCounters(
  text: string,
): { readonly receivedBytes: number; readonly transmittedBytes: number } | null {
  let receivedBytes = 0;
  let transmittedBytes = 0;
  let found = false;
  for (const line of text.split("\n")) {
    const match = /^\s*([^:\s]+):\s*(.+)$/.exec(line);
    if (!match || VIRTUAL_INTERFACE.test(match[1]!)) continue;
    // Receive: bytes packets errs drop fifo frame compressed multicast; then transmit, bytes first.
    const fields = match[2]!.trim().split(/\s+/).map(Number);
    const received = fields[0];
    const transmitted = fields[8];
    if (!Number.isSafeInteger(received) || !Number.isSafeInteger(transmitted)) continue;
    receivedBytes += received!;
    transmittedBytes += transmitted!;
    found = true;
  }
  return found ? { receivedBytes, transmittedBytes } : null;
}

/** Throughput between two readings; none across a counter reset or without an earlier reading. */
export function networkRate(
  before: NetworkCounters | null,
  after: NetworkCounters | null,
): HostNetworkRate | null {
  if (before === null || after === null || after.at <= before.at) return null;
  const received = after.receivedBytes - before.receivedBytes;
  const transmitted = after.transmittedBytes - before.transmittedBytes;
  if (received < 0 || transmitted < 0) return null;
  const seconds = (after.at - before.at) / 1000;
  return {
    receiveBytesPerSecond: Math.round(received / seconds),
    transmitBytesPerSecond: Math.round(transmitted / seconds),
  };
}

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const hostResources = yield* HostResources.HostResources;

  const readCounters = Effect.fn("HostTelemetry.readNetworkCounters")(function* () {
    // macOS and Windows have no counter file; their samples leave network out.
    if (platform !== "linux") return null;
    const counters = parseLinuxNetworkCounters(
      yield* fs.readFileString("/proc/net/dev").pipe(Effect.orElseSucceed(() => "")),
    );
    return counters === null ? null : { ...counters, at: yield* Clock.currentTimeMillis };
  });

  const samples = Stream.unwrap(
    Effect.gen(function* () {
      // Each listener keeps its own previous reading, so a rate covers that listener's interval.
      const previous = yield* Ref.make<NetworkCounters | null>(null);
      const sample = Effect.fn("HostTelemetry.sample")(function* () {
        const [resources, counters] = yield* Effect.all([hostResources.read, readCounters()], {
          concurrency: "unbounded",
        });
        const before = yield* Ref.getAndSet(previous, counters);
        return { resources, network: networkRate(before, counters) } satisfies HostTelemetrySample;
      });
      return Stream.fromEffectSchedule(sample(), Schedule.spaced(HOST_TELEMETRY_INTERVAL));
    }),
  );

  return HostTelemetry.of({ samples });
});

export const layer = Layer.effect(HostTelemetry, make);
