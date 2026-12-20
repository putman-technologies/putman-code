import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  agentAlert,
  agentAlertMessage,
  apnsNotification,
  decideThreadAlert,
  nextThreadAlertMemory,
  testAlert,
  testAlertMessage,
} from "./pushAlerts.ts";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const minutesAgo = (minutes: number) => isoAt(NOW - minutes * 60_000);

function state(
  phase: RelayAgentActivityState["phase"],
  updatedAt = minutesAgo(0),
): RelayAgentActivityState {
  return {
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-1"),
    projectTitle: "PutmanCode",
    threadTitle: "Fix Android notifications",
    phase,
    headline: phase === "completed" ? "Agent finished" : "Approval needed",
    modelTitle: "Claude",
    updatedAt,
    deepLink: "/threads/env-1/thread-1",
  };
}

describe("decideThreadAlert", () => {
  it("alerts when a running thread finishes or fails", () => {
    const running = nextThreadAlertMemory(state("running", minutesAgo(3)));
    expect(decideThreadAlert({ previous: running, next: state("completed"), nowMs: NOW })).toBe(
      "terminal",
    );
    expect(decideThreadAlert({ previous: running, next: state("failed"), nowMs: NOW })).toBe(
      "terminal",
    );
  });

  it("does not alert twice for the same completion", () => {
    const completed = nextThreadAlertMemory(state("completed", minutesAgo(1)));
    expect(
      decideThreadAlert({ previous: completed, next: state("completed"), nowMs: NOW }),
    ).toBeNull();
  });

  it("stays quiet about a completion older than two minutes", () => {
    const running = nextThreadAlertMemory(state("running", minutesAgo(10)));
    expect(
      decideThreadAlert({
        previous: running,
        next: state("completed", minutesAgo(5)),
        nowMs: NOW,
      }),
    ).toBeNull();
  });

  it("alerts on a new wait but not on the same wait republished", () => {
    const running = nextThreadAlertMemory(state("running", minutesAgo(1)));
    const wait = state("waiting_for_approval", minutesAgo(0));
    expect(decideThreadAlert({ previous: running, next: wait, nowMs: NOW })).toBe("attention");
    expect(
      decideThreadAlert({
        previous: nextThreadAlertMemory(wait),
        next: wait,
        nowMs: NOW + 600_000,
      }),
    ).toBeNull();
    const nextWait = state("waiting_for_approval", isoAt(NOW + 1_000));
    expect(
      decideThreadAlert({ previous: nextThreadAlertMemory(wait), next: nextWait, nowMs: NOW }),
    ).toBe("attention");
  });

  it("after a restart only fresh news alerts", () => {
    expect(
      decideThreadAlert({
        previous: undefined,
        next: state("waiting_for_input", minutesAgo(30)),
        nowMs: NOW,
      }),
    ).toBeNull();
    expect(
      decideThreadAlert({
        previous: undefined,
        next: state("waiting_for_input", minutesAgo(0)),
        nowMs: NOW,
      }),
    ).toBe("attention");
    expect(decideThreadAlert({ previous: undefined, next: state("completed"), nowMs: NOW })).toBe(
      "terminal",
    );
  });

  it("never alerts for working phases or a cleared thread", () => {
    expect(
      decideThreadAlert({ previous: undefined, next: state("running"), nowMs: NOW }),
    ).toBeNull();
    expect(
      decideThreadAlert({ previous: undefined, next: state("starting"), nowMs: NOW }),
    ).toBeNull();
    expect(
      decideThreadAlert({
        previous: nextThreadAlertMemory(state("running")),
        next: null,
        nowMs: NOW,
      }),
    ).toBeNull();
  });
});

describe("FCM messages", () => {
  it("builds an alert that opens the chat and replaces older alerts for it", () => {
    const message = agentAlertMessage("token-1", state("completed"));
    expect(message).toEqual({
      token: "token-1",
      notification: { title: "Fix Android notifications", body: "Agent finished · PutmanCode" },
      data: {
        putman_kind: "agent_alert",
        deepLink: "/threads/env-1/thread-1",
        environmentId: "env-1",
        threadId: "thread-1",
        phase: "completed",
      },
      android: {
        priority: "HIGH",
        ttl: "3600s",
        notification: { channel_id: "agent-alerts", tag: "agent-alert:thread-1", color: "#ff5b23" },
      },
    });
  });

  it("keeps every data value a string, as FCM requires", () => {
    for (const message of [agentAlertMessage("t", state("failed")), testAlertMessage("t")]) {
      for (const value of Object.values(message.data)) expect(typeof value).toBe("string");
    }
  });
});

describe("APNs notifications", () => {
  it("builds an iPhone alert with the chat's data where expo-notifications reads it", () => {
    expect(apnsNotification(agentAlert(state("waiting_for_approval")))).toEqual({
      collapseId: "agent-alert:thread-1",
      ttlSeconds: 3600,
      payload: {
        aps: {
          alert: { title: "Fix Android notifications", body: "Approval needed · PutmanCode" },
          sound: "default",
          "thread-id": "thread-1",
        },
        body: {
          putman_kind: "agent_alert",
          deepLink: "/threads/env-1/thread-1",
          environmentId: "env-1",
          threadId: "thread-1",
          phase: "waiting_for_approval",
        },
      },
    });
  });

  it("keeps the collapse id within APNs's 64 bytes", () => {
    const long = apnsNotification({ ...testAlert, tag: `agent-alert:${"é".repeat(60)}` });
    expect(Buffer.byteLength(long.collapseId, "utf8")).toBeLessThanOrEqual(64);
    expect(long.collapseId.startsWith("agent-alert:é")).toBe(true);
    expect(apnsNotification(testAlert).payload.aps["thread-id"]).toBe("putman-test");
  });
});
