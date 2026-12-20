import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  environmentsToGrant,
  liveSkips,
  ownsServerLoginItem,
  SERVER_LOGIN_RETRY_MS,
  serverLoginGrantId,
  serverLoginRequestId,
  sortServerLoginGrants,
  type ServerLoginGrant,
  type ServerLoginRequest,
} from "./putmanPlusServerLogins.ts";

const NOW = Date.parse("2026-12-20T18:30:00.000Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
// The id pattern the PutmanPlus API accepts for item ids.
const ITEM_ID = /^[A-Za-z0-9._:@/+=-]{1,200}$/;

function request(overrides: Partial<ServerLoginRequest> = {}): ServerLoginRequest {
  return {
    v: 1,
    deviceId: "phone-1",
    deviceName: "iPhone 16 Pro Max",
    have: [],
    skip: [],
    requestedAt: iso(NOW - 60_000),
    ...overrides,
  };
}

function grant(overrides: Partial<ServerLoginGrant> = {}): ServerLoginGrant {
  return {
    v: 1,
    environmentId: "env-vps",
    label: "putman-vps",
    pairingUrl: "https://putman-t3.tail317159.ts.net/pair#token=abc",
    expiresAt: iso(NOW + 4 * 60_000),
    requestedAt: iso(NOW - 60_000),
    ...overrides,
  };
}

describe("server sign-in ids", () => {
  it("makes item ids the API accepts, whatever the device and environment ids hold", () => {
    expect(serverLoginRequestId("9f37783d-59ab-41eb-819d-d488019d5")).toMatch(ITEM_ID);
    expect(serverLoginGrantId("phone 1", "env/ü#1")).toMatch(ITEM_ID);
    expect(serverLoginGrantId("a_b", "c")).not.toBe(serverLoginGrantId("a", "b_c"));
  });

  it("gives each device only its own request and links", () => {
    const owns = ownsServerLoginItem("phone-1");
    expect(owns(serverLoginRequestId("phone-1"))).toBe(true);
    expect(owns(serverLoginGrantId("phone-1", "env-vps"))).toBe(true);
    expect(owns(serverLoginRequestId("phone-12"))).toBe(false);
    expect(owns(serverLoginGrantId("phone-12", "env-vps"))).toBe(false);
    expect(owns("anthropic-api-key")).toBe(false);
  });
});

describe("environmentsToGrant", () => {
  const eligible = ["env-vps", "env-mac", "env-lab"];

  it("links the servers the device lacks, minus the ones it skips", () => {
    expect(
      environmentsToGrant({
        request: request({ have: ["env-mac"], skip: ["env-lab"] }),
        eligible,
        grants: new Map(),
        nowMs: NOW,
      }),
    ).toEqual(["env-vps"]);
  });

  it("answers each request once per server, and again when the device asks again", () => {
    const answered = new Map([["env-vps", grant()]]);
    expect(
      environmentsToGrant({
        request: request(),
        eligible: ["env-vps"],
        grants: answered,
        nowMs: NOW,
      }),
    ).toEqual([]);
    expect(
      environmentsToGrant({
        request: request({ requestedAt: iso(NOW) }),
        eligible: ["env-vps"],
        grants: answered,
        nowMs: NOW,
      }),
    ).toEqual(["env-vps"]);
  });

  it("ignores a request too old for a link to still be used", () => {
    expect(
      environmentsToGrant({
        request: request({ requestedAt: iso(NOW - 31 * 60_000) }),
        eligible,
        grants: new Map(),
        nowMs: NOW,
      }),
    ).toEqual([]);
  });
});

describe("sortServerLoginGrants", () => {
  it("uses live links and drops expired, unreadable, and already-connected ones", () => {
    const sorted = sortServerLoginGrants({
      grants: [
        { id: "live", value: JSON.stringify(grant()) },
        { id: "expired", value: JSON.stringify(grant({ expiresAt: iso(NOW - 1) })) },
        { id: "connected", value: JSON.stringify(grant({ environmentId: "env-mac" })) },
        { id: "garbage", value: "{not json" },
      ],
      connected: new Set(["env-mac"]),
      nowMs: NOW,
    });
    expect(sorted.redeem.map((entry) => entry.id)).toEqual(["live"]);
    expect(sorted.redeem[0]?.grant.pairingUrl).toBe(
      "https://putman-t3.tail317159.ts.net/pair#token=abc",
    );
    expect(sorted.discard).toEqual(["expired", "connected", "garbage"]);
  });
});

describe("liveSkips", () => {
  it("lets a failed server be tried again once its wait is over", () => {
    expect(liveSkips({ recent: NOW - 60_000, old: NOW - SERVER_LOGIN_RETRY_MS - 1 }, NOW)).toEqual({
      recent: NOW - 60_000,
    });
  });
});
