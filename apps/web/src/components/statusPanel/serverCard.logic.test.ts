import { EnvironmentId, type HostResourcesSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  dotsForNetwork,
  dotsForShare,
  formatDiskFree,
  formatMemoryValue,
  formatNetworkValue,
  pressureTone,
  readServerCard,
  resolveOverflowStatus,
  serverCardChoices,
} from "./serverCard.logic";

const GB = 1024 ** 3;
const server1 = EnvironmentId.make("server1");

describe("dotsForShare", () => {
  it("fills one dot per tenth and at least one for any load", () => {
    expect(dotsForShare(0)).toBe(0);
    expect(dotsForShare(0.01)).toBe(1);
    expect(dotsForShare(0.31)).toBe(3);
    expect(dotsForShare(0.59)).toBe(6);
    expect(dotsForShare(1)).toBe(10);
    expect(dotsForShare(1.4)).toBe(10);
    expect(dotsForShare(Number.NaN)).toBe(0);
  });
});

describe("dotsForNetwork", () => {
  it("climbs by orders of magnitude", () => {
    const rate = (bytes: number) => ({ receiveBytesPerSecond: bytes, transmitBytesPerSecond: 0 });
    expect(dotsForNetwork(rate(500))).toBe(0);
    expect(dotsForNetwork(rate(100 * 1024))).toBe(4);
    expect(dotsForNetwork(rate(4.7 * 1024 * 1024))).toBe(7);
    expect(dotsForNetwork(rate(500 * 1024 * 1024))).toBe(10);
  });
});

describe("readServerCard", () => {
  it("reads memory in use and the primary disk's free space", () => {
    const resources: HostResourcesSnapshot = {
      sampledAt: 1,
      cpuUtilization: 0.31,
      cpuCount: 12,
      availableMemoryBytes: 26 * GB,
      totalMemoryBytes: 64 * GB,
      diskFreeBytes: 612 * GB,
      diskTotalBytes: 1000 * GB,
    };
    const reading = readServerCard(resources, null);
    expect(reading.cpu).toEqual({ share: 0.31, count: 12 });
    expect(reading.memory).toEqual({ usedBytes: 38 * GB, totalBytes: 64 * GB });
    expect(reading.disk?.freeBytes).toBe(612 * GB);
    expect(reading.disk?.usedShare).toBeCloseTo(0.39, 2);
    expect(reading.network).toBeNull();
  });

  it("drops memory and disk a server cannot measure", () => {
    const reading = readServerCard(
      {
        sampledAt: 1,
        cpuUtilization: null,
        cpuCount: 4,
        availableMemoryBytes: 0,
        totalMemoryBytes: 0,
      },
      null,
    );
    expect(reading.memory).toBeNull();
    expect(reading.disk).toBeNull();
  });
});

describe("value formatting", () => {
  it("writes memory in one unit", () => {
    expect(formatMemoryValue(38 * GB, 64 * GB)).toBe("38 / 64 GB");
    expect(formatMemoryValue(0.5 * GB, 8 * GB)).toBe("0.5 / 8.0 GB");
  });

  it("writes network both ways in the larger side's unit", () => {
    expect(
      formatNetworkValue({
        receiveBytesPerSecond: 4.1 * 1024 * 1024,
        transmitBytesPerSecond: 0.6 * 1024 * 1024,
      }),
    ).toBe("↓4.1 ↑0.6 MB/s");
    expect(formatNetworkValue({ receiveBytesPerSecond: 0, transmitBytesPerSecond: 0 })).toBe(
      "↓0 ↑0 B/s",
    );
  });

  it("writes free disk space compactly", () => {
    expect(formatDiskFree(612 * GB)).toBe("612 GB");
    expect(formatDiskFree(1.4 * 1024 * GB)).toBe("1.4 TB");
  });
});

describe("pressureTone", () => {
  it("colors elevated and severe pressure", () => {
    expect(pressureTone("none")).toBeNull();
    expect(pressureTone(undefined)).toBeNull();
    expect(pressureTone("elevated")).toBe("warning");
    expect(pressureTone("severe")).toBe("error");
  });
});

describe("resolveOverflowStatus", () => {
  const linkedNames = new Map([[server1, "server1"]]);
  const calm = { cpu: "none", memory: "none" } as const;

  it("is off without an overflow machine, or one no longer linked", () => {
    expect(
      resolveOverflowStatus({ overflowEnvironmentId: null, linkedNames, pressure: calm }),
    ).toEqual({ kind: "off" });
    expect(
      resolveOverflowStatus({
        overflowEnvironmentId: EnvironmentId.make("gone"),
        linkedNames,
        pressure: calm,
      }),
    ).toEqual({ kind: "off" });
  });

  it("is on and waiting while this machine is calm", () => {
    expect(
      resolveOverflowStatus({ overflowEnvironmentId: server1, linkedNames, pressure: calm }),
    ).toEqual({ kind: "on", target: "server1" });
  });

  it("sends new work once CPU or memory is under pressure", () => {
    expect(
      resolveOverflowStatus({
        overflowEnvironmentId: server1,
        linkedNames,
        pressure: { ...calm, cpu: "elevated" },
      }),
    ).toEqual({ kind: "sending", target: "server1" });
    expect(
      resolveOverflowStatus({
        overflowEnvironmentId: server1,
        linkedNames,
        pressure: { ...calm, memory: "severe" },
      }),
    ).toEqual({ kind: "sending", target: "server1" });
  });
});

describe("serverCardChoices", () => {
  const home = EnvironmentId.make("putman-01");
  const overflow = EnvironmentId.make("putman-02");
  const laptop = EnvironmentId.make("macbook");
  const offline = EnvironmentId.make("putman-03");

  it("lists the thread's machine, then connected linked servers, and no laptops", () => {
    const machines = new Map([
      [overflow, { connected: true, machine: "server" as const }],
      [laptop, { connected: true, machine: "laptop" as const }],
      [offline, { connected: false, machine: "server" as const }],
    ]);
    expect(
      serverCardChoices({
        home,
        linked: [laptop, overflow, offline, home],
        describe: (environmentId) => machines.get(environmentId),
      }),
    ).toEqual([home, overflow]);
  });

  it("keeps the thread's own machine even when it is a laptop", () => {
    expect(
      serverCardChoices({
        home: laptop,
        linked: [home],
        describe: () => ({ connected: true, machine: "server" }),
      }),
    ).toEqual([laptop, home]);
  });
});
