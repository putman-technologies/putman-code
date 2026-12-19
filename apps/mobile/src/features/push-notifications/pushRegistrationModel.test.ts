import { describe, expect, it } from "vite-plus/test";

import {
  type EnvironmentPushStatus,
  isUnknownMethodFailure,
  planPushSync,
  type PushPermission,
  type PushSessionMark,
  pushStatusSummary,
  shouldAskForPushPermission,
} from "./pushRegistrationModel";

const GRANTED: PushPermission = { status: "granted", canAskAgain: true };
const DENIED: PushPermission = { status: "denied", canAskAgain: false };
const UNDETERMINED: PushPermission = { status: "undetermined", canAskAgain: true };

const NONE = new Map<string, PushSessionMark>();

function plan(overrides: Partial<Parameters<typeof planPushSync<string>>[0]> = {}) {
  return planPushSync<string>({
    enabled: true,
    permission: GRANTED,
    token: "token-1",
    sessions: new Map([
      ["env-a", 1],
      ["env-b", 3],
    ]),
    registered: NONE,
    unregistered: NONE,
    ...overrides,
  });
}

describe("planPushSync", () => {
  it("registers with every connected environment it has not told yet", () => {
    expect(plan()).toEqual({ register: ["env-a", "env-b"], unregister: [] });
  });

  it("skips environments already told in this session with this token", () => {
    expect(plan({ registered: new Map([["env-a", { generation: 1, token: "token-1" }]]) })).toEqual(
      { register: ["env-b"], unregister: [] },
    );
  });

  it("registers again after a reconnect starts a new session", () => {
    expect(
      plan({
        registered: new Map([
          ["env-a", { generation: 1, token: "token-1" }],
          ["env-b", { generation: 2, token: "token-1" }],
        ]),
      }),
    ).toEqual({ register: ["env-b"], unregister: [] });
  });

  it("registers everywhere again when Firebase replaces the token", () => {
    expect(
      plan({
        token: "token-2",
        registered: new Map([
          ["env-a", { generation: 1, token: "token-1" }],
          ["env-b", { generation: 3, token: "token-1" }],
        ]),
      }),
    ).toEqual({ register: ["env-a", "env-b"], unregister: [] });
  });

  it("registers nowhere without permission or a token", () => {
    const nothing = { register: [], unregister: [] };
    expect(plan({ permission: DENIED })).toEqual(nothing);
    expect(plan({ permission: UNDETERMINED })).toEqual(nothing);
    expect(plan({ permission: null })).toEqual(nothing);
    expect(plan({ token: null })).toEqual(nothing);
    expect(plan({ sessions: new Map() })).toEqual(nothing);
  });

  it("turned off, tells each connected environment to forget the phone once per session", () => {
    expect(plan({ enabled: false })).toEqual({ register: [], unregister: ["env-a", "env-b"] });
    expect(
      plan({
        enabled: false,
        permission: DENIED,
        unregistered: new Map([["env-b", { generation: 3, token: "token-1" }]]),
      }),
    ).toEqual({ register: [], unregister: ["env-a"] });
    expect(plan({ enabled: false, token: null })).toEqual({ register: [], unregister: [] });
  });
});

describe("shouldAskForPushPermission", () => {
  const ask = (overrides: Partial<Parameters<typeof shouldAskForPushPermission>[0]> = {}) =>
    shouldAskForPushPermission({
      enabled: true,
      permission: UNDETERMINED,
      alreadyAsked: false,
      connectedEnvironments: 1,
      ...overrides,
    });

  it("asks the first time the app is connected to a server", () => {
    expect(ask()).toBe(true);
  });

  it("does not ask before a server is connected, or a second time", () => {
    expect(ask({ connectedEnvironments: 0 })).toBe(false);
    expect(ask({ alreadyAsked: true })).toBe(false);
  });

  it("does not ask when it is off, already allowed, unknown, or Android will not show the prompt", () => {
    expect(ask({ enabled: false })).toBe(false);
    expect(ask({ permission: GRANTED })).toBe(false);
    expect(ask({ permission: null })).toBe(false);
    expect(ask({ permission: DENIED })).toBe(false);
  });
});

describe("pushStatusSummary", () => {
  const summary = (
    overrides: Partial<Parameters<typeof pushStatusSummary>[0]> & {
      readonly statuses?: ReadonlyMap<string, EnvironmentPushStatus>;
    } = {},
  ) =>
    pushStatusSummary({
      enabled: true,
      permission: GRANTED,
      connectedEnvironmentIds: ["env-a", "env-b"],
      statuses: new Map(),
      ...overrides,
    });

  it("is off when the switch is off, whatever else holds", () => {
    expect(summary({ enabled: false, permission: DENIED })).toBe("off");
  });

  it("asks for Android's permission when it was denied", () => {
    expect(summary({ permission: DENIED })).toBe("permission-denied");
    expect(summary({ permission: { status: "undetermined", canAskAgain: false } })).toBe(
      "permission-denied",
    );
    expect(summary({ permission: UNDETERMINED })).toBe("on");
  });

  it("says the server cannot send when no connected environment can", () => {
    expect(
      summary({
        statuses: new Map<string, EnvironmentPushStatus>([
          ["env-a", { state: "registered", pushAvailable: false }],
          ["env-b", { state: "unsupported" }],
        ]),
      }),
    ).toBe("server-unavailable");
  });

  it("is on when any connected environment can send, or none answered yet", () => {
    expect(
      summary({
        statuses: new Map<string, EnvironmentPushStatus>([
          ["env-a", { state: "registered", pushAvailable: false }],
          ["env-b", { state: "registered", pushAvailable: true }],
        ]),
      }),
    ).toBe("on");
    expect(
      summary({
        statuses: new Map<string, EnvironmentPushStatus>([
          ["env-a", { state: "registered", pushAvailable: false }],
          ["env-b", { state: "registering" }],
        ]),
      }),
    ).toBe("on");
    expect(summary({ connectedEnvironmentIds: [] })).toBe("on");
  });

  it("ignores what disconnected environments said", () => {
    expect(
      summary({
        connectedEnvironmentIds: ["env-b"],
        statuses: new Map<string, EnvironmentPushStatus>([
          ["env-a", { state: "registered", pushAvailable: true }],
          ["env-b", { state: "registered", pushAvailable: false }],
        ]),
      }),
    ).toBe("server-unavailable");
  });
});

describe("isUnknownMethodFailure", () => {
  it("recognizes an older server's answer to a method it does not know", () => {
    expect(isUnknownMethodFailure("Unknown request tag: server.registerPushDevice")).toBe(true);
    expect(isUnknownMethodFailure("Firebase is not configured on this server.")).toBe(false);
  });
});
