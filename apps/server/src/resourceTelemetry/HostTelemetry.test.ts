import { assert, describe, it } from "@effect/vitest";
import type { HostResourcesSnapshot } from "@t3tools/contracts";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as HostResources from "./HostResources.ts";
import * as HostTelemetry from "./HostTelemetry.ts";

const netDev = (eth0: readonly [number, number]) =>
  [
    "Inter-|   Receive                                                |  Transmit",
    " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
    "    lo: 9000000    100    0    0    0     0          0         0  9000000    100    0    0    0     0       0          0",
    `  eth0: ${eth0[0]}   200    0    0    0     0          0         0 ${eth0[1]}   300    0    0    0     0       0          0`,
    "docker0: 777777    10    0    0    0     0          0         0   888888     10    0    0    0     0       0          0",
  ].join("\n");

const resources: HostResourcesSnapshot = {
  sampledAt: 0,
  cpuUtilization: 0.25,
  cpuCount: 8,
  availableMemoryBytes: 4,
  totalMemoryBytes: 16,
};

describe("parseLinuxNetworkCounters", () => {
  it("sums uplinks and leaves out loopback and container bridges", () => {
    assert.deepStrictEqual(HostTelemetry.parseLinuxNetworkCounters(netDev([1000, 2000])), {
      receivedBytes: 1000,
      transmittedBytes: 2000,
    });
  });

  it("reads nothing from a file without interfaces", () => {
    assert.strictEqual(HostTelemetry.parseLinuxNetworkCounters(""), null);
  });
});

describe("networkRate", () => {
  it("is bytes per second over the interval", () => {
    assert.deepStrictEqual(
      HostTelemetry.networkRate(
        { at: 0, receivedBytes: 0, transmittedBytes: 100 },
        { at: 2000, receivedBytes: 4000, transmittedBytes: 1100 },
      ),
      { receiveBytesPerSecond: 2000, transmitBytesPerSecond: 500 },
    );
  });

  it("gives none across a counter reset", () => {
    assert.strictEqual(
      HostTelemetry.networkRate(
        { at: 0, receivedBytes: 5000, transmittedBytes: 0 },
        { at: 1000, receivedBytes: 10, transmittedBytes: 0 },
      ),
      null,
    );
  });
});

describe("HostTelemetry.samples", () => {
  it.effect("sends resources at once and network throughput from the second sample", () => {
    const readings = [netDev([1000, 500]), netDev([11000, 5500])];
    const layer = Layer.effect(HostTelemetry.HostTelemetry, HostTelemetry.make).pipe(
      Layer.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            readFileString: () => Effect.succeed(readings.shift() ?? ""),
          }),
          Layer.succeed(
            HostResources.HostResources,
            HostResources.HostResources.of({
              read: Effect.succeed(resources),
              pressure: Stream.empty,
              readPressure: Effect.succeed(CALM_HOST_PRESSURE),
            }),
          ),
        ),
      ),
      Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
    );
    return Effect.gen(function* () {
      const telemetry = yield* HostTelemetry.HostTelemetry;
      const fiber = yield* telemetry.samples.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* TestClock.adjust(HostTelemetry.HOST_TELEMETRY_INTERVAL);
      const samples = yield* Fiber.join(fiber);
      assert.deepStrictEqual(samples, [
        { resources, network: null },
        { resources, network: { receiveBytesPerSecond: 2000, transmitBytesPerSecond: 1000 } },
      ]);
    }).pipe(Effect.provide(layer));
  });
});
