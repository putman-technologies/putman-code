import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  liveActivityAttentionKey,
  liveActivityEndPush,
  liveActivityStartPush,
  liveActivityUpdatePush,
  makeLiveActivityAggregate,
  type LiveThreadState,
  withLiveActivityTitle,
} from "./liveActivities.ts";

const MINUTE = 60 * 1000;
const NOW = Date.parse("2026-12-25T12:00:00.000Z");

function entry(
  phase: RelayAgentActivityState["phase"],
  thread: string,
  options: { readonly ageMs?: number; readonly title?: string } = {},
): LiveThreadState {
  const at = NOW - (options.ageMs ?? 0);
  return {
    receivedAtMs: at,
    state: {
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make(thread),
      projectTitle: "PutmanCode",
      threadTitle: options.title ?? `Chat ${thread}`,
      phase,
      headline: "Agent is working",
      modelTitle: "Claude",
      updatedAt: DateTime.formatIso(DateTime.makeUnsafe(at)),
      deepLink: `/threads/env-1/${thread}`,
    },
  };
}

function decodeProps(push: ReturnType<typeof liveActivityUpdatePush>) {
  const state = push.payload.aps["content-state"] as { name: string; props: string };
  return { name: state.name, props: JSON.parse(state.props) as Record<string, unknown> };
}

describe("makeLiveActivityAggregate", () => {
  it("shows nothing without thread states", () => {
    expect(makeLiveActivityAggregate({ states: [], nowMs: NOW })).toBeNull();
  });

  it("puts chats that need the person first, then failures, working and finished chats", () => {
    const aggregate = makeLiveActivityAggregate({
      states: [
        entry("running", "working", { ageMs: 1 * MINUTE }),
        entry("completed", "done", { ageMs: 2 * MINUTE }),
        entry("waiting_for_approval", "approval", { ageMs: 3 * MINUTE }),
        entry("failed", "broken", { ageMs: 4 * MINUTE }),
      ],
      nowMs: NOW,
    });
    expect(aggregate?.activities.map((row) => [row.threadId, row.status])).toEqual([
      ["approval", "Approval"],
      ["broken", "Failed"],
      ["working", "Working"],
      ["done", "Done"],
    ]);
    // Failed and finished chats no longer count as active.
    expect(aggregate?.activeCount).toBe(2);
    expect(aggregate?.title).toBe("PutmanCode");
    expect(aggregate?.subtitle).toBe("Agent work in progress");
  });

  it("says how the work ended once nothing is active", () => {
    const completed = makeLiveActivityAggregate({
      states: [entry("completed", "done")],
      nowMs: NOW,
    });
    expect(completed).toMatchObject({ activeCount: 0, subtitle: "Agent work completed" });
    const failed = makeLiveActivityAggregate({ states: [entry("failed", "broken")], nowMs: NOW });
    expect(failed?.subtitle).toBe("Agent work failed");
  });

  it("drops finished chats after a while and working chats not heard of in hours", () => {
    expect(
      makeLiveActivityAggregate({
        states: [entry("completed", "done", { ageMs: 16 * MINUTE })],
        nowMs: NOW,
      }),
    ).toBeNull();
    expect(
      makeLiveActivityAggregate({
        states: [entry("running", "stuck", { ageMs: 3 * 60 * MINUTE })],
        nowMs: NOW,
      }),
    ).toBeNull();
    // A heartbeat keeps a long run on the card even though its own time is old.
    const heartbeat = entry("running", "long", { ageMs: 3 * 60 * MINUTE });
    expect(
      makeLiveActivityAggregate({
        states: [{ ...heartbeat, receivedAtMs: NOW - MINUTE }],
        nowMs: NOW,
      })?.activeCount,
    ).toBe(1);
  });

  it("shows at most five chats", () => {
    const states = Array.from({ length: 8 }, (_, index) => entry("running", `chat-${index}`));
    const aggregate = makeLiveActivityAggregate({ states, nowMs: NOW });
    expect(aggregate?.activities).toHaveLength(5);
    expect(aggregate?.activeCount).toBe(8);
  });

  it("keeps a failure on a full card", () => {
    const states = [
      ...Array.from({ length: 5 }, (_, index) =>
        entry("running", `chat-${index}`, { ageMs: MINUTE }),
      ),
      entry("failed", "broken", { ageMs: 5 * MINUTE }),
    ];
    const aggregate = makeLiveActivityAggregate({ states, nowMs: NOW });
    expect(aggregate?.activities.map((row) => row.threadId)[0]).toBe("broken");
    expect(aggregate?.activities).toHaveLength(5);
  });

  it("uses the phone's name for the server as the title", () => {
    const aggregate = makeLiveActivityAggregate({ states: [entry("running", "a")], nowMs: NOW });
    expect(aggregate && withLiveActivityTitle(aggregate, "VPS").title).toBe("VPS");
    expect(aggregate && withLiveActivityTitle(aggregate, undefined).title).toBe("PutmanCode");
  });
});

describe("liveActivityAttentionKey", () => {
  it("changes only when a chat starts needing the person or finishes", () => {
    const key = (...states: Array<LiveThreadState>) => {
      const aggregate = makeLiveActivityAggregate({ states, nowMs: NOW });
      return aggregate === null ? null : liveActivityAttentionKey(aggregate);
    };
    expect(key(entry("starting", "a"))).toBe(key(entry("running", "a")));
    expect(key(entry("running", "a"))).not.toBe(key(entry("waiting_for_input", "a")));
    expect(key(entry("running", "a"))).not.toBe(key(entry("completed", "a")));
  });
});

describe("Live Activity pushes", () => {
  const nowSeconds = Math.floor(NOW / 1000);
  const working = makeLiveActivityAggregate({
    states: [entry("running", "a", { title: "Fix the login page" })],
    nowMs: NOW,
  })!;

  it("starts a card with the link that tells the phone which server it is from", () => {
    const push = liveActivityStartPush({
      aggregate: withLiveActivityTitle(working, "VPS"),
      link: "putmancode:///?liveActivity=env-1",
      nowSeconds,
    });
    expect(push).toMatchObject({ event: "start", priority: 10 });
    expect(push.payload.aps).toMatchObject({
      event: "start",
      timestamp: nowSeconds,
      "attributes-type": "LiveActivityAttributes",
      attributes: { url: "putmancode:///?liveActivity=env-1" },
      alert: { title: "VPS", body: "Working · Fix the login page" },
      "input-push-token": 1,
      "stale-date": nowSeconds + 600,
    });
    // Apple requires an alert on a start; without a sound it doesn't buzz the phone.
    expect(push.payload.aps.alert).not.toHaveProperty("sound");
    expect(decodeProps(push)).toEqual({
      name: "AgentActivity",
      props: withLiveActivityTitle(working, "VPS"),
    });
  });

  it("sends routine updates at low priority and news at high priority", () => {
    expect(liveActivityUpdatePush({ aggregate: working, nowSeconds, urgent: false })).toMatchObject(
      { event: "update", priority: 5 },
    );
    expect(liveActivityUpdatePush({ aggregate: working, nowSeconds, urgent: true }).priority).toBe(
      10,
    );
  });

  it("marks the card out of date only while agents work", () => {
    const waiting = makeLiveActivityAggregate({
      states: [entry("waiting_for_approval", "a")],
      nowMs: NOW,
    })!;
    const push = liveActivityUpdatePush({ aggregate: waiting, nowSeconds, urgent: true });
    expect(push.payload.aps).not.toHaveProperty("stale-date");
    expect(push.payload.aps["relevance-score"]).toBe(100);
  });

  it("ends a card with its final content, or without content when there is none", () => {
    const done = makeLiveActivityAggregate({ states: [entry("completed", "a")], nowMs: NOW })!;
    const withContent = liveActivityEndPush({
      aggregate: done,
      nowSeconds,
      dismissAfterSeconds: 30,
    });
    expect(withContent.payload.aps).toMatchObject({
      event: "end",
      "dismissal-date": nowSeconds + 30,
    });
    expect(decodeProps(withContent).props.subtitle).toBe("Agent work completed");
    const empty = liveActivityEndPush({ aggregate: null, nowSeconds, dismissAfterSeconds: 15 });
    expect(empty.payload.aps).not.toHaveProperty("content-state");
  });

  it("fits Apple's 4 KB limit by shortening titles and dropping the lowest rows", () => {
    const long = "Ünïcödé title that goes on and on ".repeat(20);
    const states = Array.from({ length: 5 }, (_, index) =>
      entry("running", `thread-with-a-long-id-${index}-${"x".repeat(150)}`, { title: long }),
    );
    const aggregate = makeLiveActivityAggregate({ states, nowMs: NOW })!;
    const push = liveActivityUpdatePush({ aggregate, nowSeconds, urgent: false });
    expect(Buffer.byteLength(JSON.stringify(push.payload), "utf8")).toBeLessThanOrEqual(4096);
    const rows = decodeProps(push).props.activities as Array<{ threadTitle: string }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.threadTitle.length).toBeLessThan(long.length);
  });
});
