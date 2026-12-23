import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { createBoxKeyPair } from "./putmanPlusCrypto.ts";
import {
  answerServerLoginPrompt,
  decodeAnyServerLoginGrant,
  decodeServerLoginDecision,
  defaultLocalServerLoginMode,
  environmentsToGrant,
  isServerLoginPendingFrom,
  liveSkips,
  nextLocalServerLoginMode,
  ownsServerLoginItem,
  readServerLoginGrant,
  SERVER_LOGIN_RETRY_MS,
  serverLoginAction,
  serverLoginApproval,
  serverLoginDecisionId,
  serverLoginGrantId,
  serverLoginGrantValue,
  serverLoginItemKind,
  serverLoginPendingId,
  serverLoginRequestId,
  sortServerLoginGrants,
  type RememberedPhone,
  type ServerLoginDecision,
  type ServerLoginGrant,
  type ServerLoginModeRecord,
  type ServerLoginPrompt,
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

  it("gives each device only its own request, links, answer and prompt markers", () => {
    const owns = ownsServerLoginItem("phone-1");
    expect(owns(serverLoginRequestId("phone-1"))).toBe(true);
    expect(owns(serverLoginGrantId("phone-1", "env-vps"))).toBe(true);
    expect(owns(serverLoginDecisionId("phone-1"))).toBe(true);
    expect(owns(serverLoginPendingId("phone-1", "mac"))).toBe(true);
    expect(owns(serverLoginRequestId("phone-12"))).toBe(false);
    expect(owns(serverLoginGrantId("phone-12", "env-vps"))).toBe(false);
    expect(owns(serverLoginDecisionId("phone-12"))).toBe(false);
    expect(owns(serverLoginPendingId("phone-12", "mac"))).toBe(false);
    expect(owns("anthropic-api-key")).toBe(false);
    expect(serverLoginDecisionId("phone 1")).toMatch(ITEM_ID);
    expect(serverLoginPendingId("phone 1", "mac/1")).toMatch(ITEM_ID);
  });

  it("tells a device's links apart from its other items", () => {
    const kind = serverLoginItemKind("phone-1");
    expect(kind(serverLoginRequestId("phone-1"))).toBe("request");
    expect(kind(serverLoginGrantId("phone-1", "env-vps"))).toBe("grant");
    expect(kind(serverLoginDecisionId("phone-1"))).toBe("decision");
    expect(kind(serverLoginPendingId("phone-1", "mac"))).toBe("pending");
    expect(kind("connect-mode")).toBeNull();
  });

  it("finds one computer's prompt markers across devices", () => {
    const mine = isServerLoginPendingFrom("mac:1");
    expect(mine(serverLoginPendingId("phone-1", "mac:1"))).toBe(true);
    expect(mine(serverLoginPendingId("phone:2", "mac:1"))).toBe(true);
    expect(mine(serverLoginPendingId("phone-1", "mac:12"))).toBe(false);
    expect(mine(serverLoginPendingId("phone-1", "pc"))).toBe(false);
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

describe("sealed links", () => {
  const phone = createBoxKeyPair();
  const id = serverLoginGrantId("phone-1", "env-vps");

  it("seals links for a device that sent a key, readable only with its secret key", () => {
    const value = serverLoginGrantValue(request({ boxKey: phone.publicKey }), id, grant());
    expect(value).not.toContain("putman-t3.tail317159.ts.net");
    expect(Option.getOrNull(decodeAnyServerLoginGrant(value))?.requestedAt).toBe(
      grant().requestedAt,
    );
    expect(Option.getOrNull(readServerLoginGrant(id, value, phone.secretKey))).toEqual(grant());
    expect(Option.isNone(readServerLoginGrant(id, value, createBoxKeyPair().secretKey))).toBe(true);
    expect(Option.isNone(readServerLoginGrant(id, value, null))).toBe(true);
    // Moved to another server's slot, the box no longer opens.
    expect(
      Option.isNone(
        readServerLoginGrant(serverLoginGrantId("phone-1", "env-mac"), value, phone.secretKey),
      ),
    ).toBe(true);
  });

  it("keeps plain links for devices from before keys, and still reads them", () => {
    const value = serverLoginGrantValue(request(), id, grant());
    expect(JSON.parse(value)).toEqual(grant());
    expect(Option.getOrNull(readServerLoginGrant(id, value, phone.secretKey))).toEqual(grant());
  });

  it("redeems sealed links and drops ones this phone can't open", () => {
    const mine = serverLoginGrantValue(request({ boxKey: phone.publicKey }), id, grant());
    const theirs = serverLoginGrantValue(
      request({ boxKey: createBoxKeyPair().publicKey }),
      "other",
      grant(),
    );
    const sorted = sortServerLoginGrants({
      grants: [
        { id, value: mine },
        { id: "other", value: theirs },
      ],
      connected: new Set(),
      nowMs: NOW,
      boxSecretKey: phone.secretKey,
    });
    expect(sorted.redeem.map((entry) => entry.id)).toEqual([id]);
    expect(sorted.discard).toEqual(["other"]);
  });
});

describe("serverLoginAction", () => {
  const phone = createBoxKeyPair();
  const keyed = request({ boxKey: phone.publicKey });
  const remembered: RememberedPhone = {
    boxKey: phone.publicKey,
    deviceName: "iPhone 16 Pro Max",
    allowedAt: iso(NOW - 86_400_000),
  };
  const decision = (overrides: Partial<ServerLoginDecision> = {}): ServerLoginDecision => ({
    v: 1,
    decision: "allowed",
    deviceId: "phone-1",
    deviceName: "iPhone 16 Pro Max",
    requestedAt: keyed.requestedAt,
    boxKey: phone.publicKey,
    computer: "Desktop · macOS",
    decidedAt: iso(NOW),
    ...overrides,
  });
  const base = {
    request: keyed,
    missing: ["env-vps"],
    mode: "ask" as const,
    remembered: undefined,
    allowedHere: false,
    decision: undefined,
  };

  it("asks about a new phone by default", () => {
    expect(serverLoginAction(base)).toEqual({
      kind: "ask",
      environments: ["env-vps"],
      keyChanged: false,
    });
  });

  it("does nothing when this computer has no server to give", () => {
    expect(serverLoginAction({ ...base, missing: [] }).kind).toBe("none");
  });

  it("ignores a request whose key nothing can be sealed to, even in automatic mode", () => {
    for (const boxKey of ["not base64!", btoa("short")])
      expect(
        serverLoginAction({ ...base, mode: "automatic", request: request({ boxKey }) }).kind,
      ).toBe("none");
  });

  it("answers by itself only in automatic mode", () => {
    expect(serverLoginAction({ ...base, mode: "automatic" })).toEqual({
      kind: "grant",
      environments: ["env-vps"],
      reason: "automatic",
    });
  });

  it("remembers an allowed phone by its key, so new servers need no prompt", () => {
    expect(serverLoginAction({ ...base, remembered })).toEqual({
      kind: "grant",
      environments: ["env-vps"],
      reason: "allowed",
    });
  });

  it("asks again, with a warning, when a remembered phone's id comes with another key", () => {
    const impostor = request({ boxKey: createBoxKeyPair().publicKey });
    expect(serverLoginAction({ ...base, request: impostor, remembered })).toEqual({
      kind: "ask",
      environments: ["env-vps"],
      keyChanged: true,
    });
    // A request with no key at all can't borrow a remembered phone's approval either.
    expect(serverLoginAction({ ...base, request: request(), remembered }).kind).toBe("ask");
  });

  it("grants a keyless request only for the click that allowed it", () => {
    expect(serverLoginAction({ ...base, request: request(), allowedHere: true }).kind).toBe(
      "grant",
    );
  });

  it("drops the prompt when another computer answered the same request, without granting", () => {
    expect(serverLoginAction({ ...base, decision: decision() })).toEqual({ kind: "answered" });
    // A later request from the same phone needs this computer's own answer.
    expect(
      serverLoginAction({
        ...base,
        request: { ...keyed, requestedAt: iso(NOW) },
        decision: decision(),
      }).kind,
    ).toBe("ask");
  });

  it("never treats a synced 'allowed' for a different key as an approval", () => {
    const forged = decision({ boxKey: createBoxKeyPair().publicKey });
    expect(serverLoginAction({ ...base, decision: forged }).kind).toBe("ask");
  });

  it("stays quiet after a denial, for every later request with that key", () => {
    const denied = decision({ decision: "denied" });
    expect(serverLoginAction({ ...base, decision: denied })).toEqual({ kind: "denied" });
    expect(
      serverLoginAction({
        ...base,
        request: { ...keyed, requestedAt: iso(NOW) },
        decision: denied,
      }).kind,
    ).toBe("denied");
    // A denial from any computer outranks this computer's memory.
    expect(serverLoginAction({ ...base, remembered, decision: denied }).kind).toBe("denied");
    // A new install has a new key and gets its own prompt.
    expect(
      serverLoginAction({
        ...base,
        request: request({ boxKey: createBoxKeyPair().publicKey }),
        decision: denied,
      }).kind,
    ).toBe("ask");
  });
});

describe("nextLocalServerLoginMode", () => {
  const record = (mode: "ask" | "automatic", changedAt = NOW): string =>
    JSON.stringify({
      v: 1,
      mode,
      changedAt,
      computer: "Desktop · Windows",
    } satisfies ServerLoginModeRecord);
  const automatic = { mode: "automatic" as const, changedAt: NOW - 1000 };

  it("starts at ask", () => {
    expect(defaultLocalServerLoginMode.mode).toBe("ask");
  });

  it("takes 'ask' from another computer", () => {
    expect(nextLocalServerLoginMode(automatic, record("ask"), NOW + 5)).toEqual({
      mode: "ask",
      changedAt: NOW + 5,
      applied: record("ask"),
    });
  });

  it("never takes 'automatic' from sync, whatever time it claims", () => {
    expect(
      nextLocalServerLoginMode(defaultLocalServerLoginMode, record("automatic", NOW * 2), NOW),
    ).toEqual(defaultLocalServerLoginMode);
  });

  it("applies each synced 'ask' once, so this computer can still choose automatic after it", () => {
    const applied = nextLocalServerLoginMode(automatic, record("ask", NOW * 2), NOW);
    const chosen = { ...applied, mode: "automatic" as const, changedAt: NOW + 10 };
    expect(nextLocalServerLoginMode(chosen, record("ask", NOW * 2), NOW + 20)).toEqual(chosen);
  });

  it("ignores records it can't read", () => {
    expect(nextLocalServerLoginMode(automatic, "{bad", NOW)).toEqual(automatic);
    expect(nextLocalServerLoginMode(automatic, undefined, NOW)).toEqual(automatic);
  });
});

describe("serverLoginApproval", () => {
  const phone = createBoxKeyPair();
  const keyed = request({ boxKey: phone.publicKey });
  const marker = (overrides = {}) => ({
    v: 1 as const,
    requestedAt: keyed.requestedAt,
    boxKey: phone.publicKey,
    computer: "Desktop · macOS",
    ...overrides,
  });

  it("waits while a computer shows the prompt", () => {
    expect(
      serverLoginApproval({
        request: keyed,
        decision: undefined,
        pending: [marker(), marker()],
        nowMs: NOW,
      }),
    ).toEqual({ state: "waiting", computers: ["Desktop · macOS"] });
  });

  it("ignores prompt markers left behind or meant for another key", () => {
    expect(
      serverLoginApproval({
        request: keyed,
        decision: undefined,
        pending: [
          marker({ requestedAt: iso(NOW - 31 * 60_000) }),
          marker({ boxKey: createBoxKeyPair().publicKey }),
        ],
        nowMs: NOW,
      }).state,
    ).toBe("idle");
  });

  it("shows a denial for this phone's key", () => {
    expect(
      serverLoginApproval({
        request: keyed,
        decision: {
          v: 1,
          decision: "denied",
          deviceId: "phone-1",
          deviceName: "iPhone 16 Pro Max",
          requestedAt: keyed.requestedAt,
          boxKey: phone.publicKey,
          computer: "Desktop · macOS",
          decidedAt: iso(NOW),
        },
        pending: [marker()],
        nowMs: NOW,
      }),
    ).toEqual({ state: "denied", computer: "Desktop · macOS", decidedAt: iso(NOW) });
  });
});

describe("answerServerLoginPrompt", () => {
  const phone = createBoxKeyPair();
  const prompt: ServerLoginPrompt = {
    deviceId: "phone-1",
    deviceName: "iPhone 16 Pro Max",
    requestedAt: iso(NOW - 60_000),
    boxKey: phone.publicKey,
  };
  const computer = { id: "mac-1", name: "Desktop · macOS" };
  const answer = (
    choice: "allow" | "deny",
    current?: ServerLoginDecision,
    overrides: Partial<ServerLoginPrompt> = {},
  ) =>
    answerServerLoginPrompt({
      prompt: { ...prompt, ...overrides },
      answer: choice,
      current,
      computer,
      nowIso: iso(NOW),
    });
  const decisionOf = (result: ReturnType<typeof answer>) =>
    Option.getOrNull(decodeServerLoginDecision(String(result?.changes[0]?.value)));

  it("allows: records the answer, takes back this computer's marker, remembers the key", () => {
    const result = answer("allow");
    expect(result?.changes.map((change) => change.id)).toEqual([
      serverLoginDecisionId("phone-1"),
      serverLoginPendingId("phone-1", "mac-1"),
    ]);
    expect(result?.changes[1]?.value).toBeNull();
    expect(decisionOf(result)).toMatchObject({
      decision: "allowed",
      deviceId: "phone-1",
      boxKey: phone.publicKey,
      requestedAt: prompt.requestedAt,
      computer: "Desktop · macOS",
    });
    expect(result?.remember).toEqual({
      boxKey: phone.publicKey,
      deviceName: "iPhone 16 Pro Max",
      allowedAt: iso(NOW),
    });
  });

  it("denies: records the denial and forgets the phone", () => {
    const result = answer("deny");
    expect(decisionOf(result)?.decision).toBe("denied");
    expect(result?.remember).toBeNull();
  });

  it("can't remember a phone that sent no key", () => {
    expect(answer("allow", undefined, { boxKey: undefined })?.remember).toBeNull();
  });

  it("lets the first answer win when another computer already answered", () => {
    const first = decisionOf(answer("deny"))!;
    expect(answer("allow", first)).toBeNull();
    const allowed = decisionOf(answer("allow"))!;
    expect(answer("deny", allowed)).toBeNull();
    // An old answer for an earlier request or another install doesn't block this one.
    expect(answer("deny", { ...allowed, requestedAt: iso(NOW - 3_600_000) })).not.toBeNull();
    expect(answer("allow", { ...first, boxKey: createBoxKeyPair().publicKey })).not.toBeNull();
  });
});
