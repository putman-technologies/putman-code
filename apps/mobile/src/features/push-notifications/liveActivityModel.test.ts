import { describe, expect, it } from "vite-plus/test";

import {
  appLinkScheme,
  type LiveActivityCard,
  liveActivityLink,
  liveActivityRegistration,
  type LiveActivityReportMark,
  orphanedLiveActivityCards,
  parseLiveActivityLink,
  planLiveActivityReports,
  shouldStartLocalLiveActivity,
} from "./liveActivityModel";

function card(overrides: Partial<LiveActivityCard> & Pick<LiveActivityCard, "activityId">) {
  return { linkKnown: true, environmentId: null, pushToken: null, ...overrides };
}

describe("liveActivityLink", () => {
  it("names the environment so the phone can tell whose card it is", () => {
    const link = liveActivityLink("putmancode-preview", "env/1 a&b");
    expect(link).toBe("putmancode-preview://?liveActivity=env%2F1%20a%26b");
    expect(parseLiveActivityLink(link)).toBe("env/1 a&b");
  });

  it("finds the environment behind a development server's host as well", () => {
    expect(parseLiveActivityLink("putmancode-dev://10.0.0.2:8081?x=1&liveActivity=env-a")).toBe(
      "env-a",
    );
  });

  it.each([
    null,
    undefined,
    "",
    "putmancode://",
    "putmancode://threads/env-a",
    "x://?liveActivity=",
  ])("reads no environment from %j", (url) => {
    expect(parseLiveActivityLink(url)).toBeNull();
  });

  it("uses the app's first scheme, which is the variant's own", () => {
    expect(appLinkScheme(["putmancode-dev", "t3code-dev"])).toBe("putmancode-dev");
    expect(appLinkScheme(undefined)).toBe("putmancode");
  });
});

describe("liveActivityRegistration", () => {
  it("sends the start token and the server's name only when the phone has them", () => {
    expect(liveActivityRegistration({ link: "l", title: " ", startToken: null })).toEqual({
      link: "l",
    });
    expect(
      liveActivityRegistration({ link: "l", title: "x".repeat(100), startToken: "abc" }),
    ).toEqual({ link: "l", title: "x".repeat(80), startToken: "abc" });
  });
});

describe("planLiveActivityReports", () => {
  const servers = new Map([
    ["env-a", { generation: 2 }],
    ["env-b", { generation: 1 }],
  ]);
  const cards = [
    card({ activityId: "a2", environmentId: "env-a", pushToken: "t2" }),
    card({ activityId: "a1", environmentId: "env-a" }),
    card({ activityId: "c1", environmentId: "env-c", pushToken: "t3" }),
  ];

  function plan(reported: ReadonlyMap<string, LiveActivityReportMark> = new Map()) {
    return planLiveActivityReports({ servers, cards, reported });
  }

  it("tells each server only its own cards, and an empty list to a server with none", () => {
    expect(plan().map(({ environmentId, activities }) => ({ environmentId, activities }))).toEqual([
      {
        environmentId: "env-a",
        activities: [{ activityId: "a1" }, { activityId: "a2", pushToken: "t2" }],
      },
      { environmentId: "env-b", activities: [] },
    ]);
  });

  it("stays quiet until the session, a card or an update token changes", () => {
    const first = plan();
    const reported = new Map(
      first.map((report) => [
        report.environmentId,
        { generation: report.generation, key: report.key },
      ]),
    );
    expect(plan(reported)).toEqual([]);

    const newSession = new Map(reported).set("env-b", { ...reported.get("env-b")!, generation: 0 });
    expect(plan(newSession).map((report) => report.environmentId)).toEqual(["env-b"]);

    const tokenArrived = planLiveActivityReports({
      servers,
      cards: cards.map((entry) =>
        entry.activityId === "a1" ? { ...entry, pushToken: "t1" } : entry,
      ),
      reported,
    });
    expect(tokenArrived.map((report) => report.environmentId)).toEqual(["env-a"]);
  });

  it("lists at most the ten cards the server accepts", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      card({ activityId: `a${String(index).padStart(2, "0")}`, environmentId: "env-a" }),
    );
    const [report] = planLiveActivityReports({
      servers: new Map([["env-a", { generation: 1 }]]),
      cards: many,
      reported: new Map(),
    });
    expect(report?.activities).toHaveLength(10);
  });
});

describe("orphanedLiveActivityCards", () => {
  it("ends cards of removed servers and cards without a link, but never one it cannot read", () => {
    const orphans = orphanedLiveActivityCards({
      cards: [
        card({ activityId: "kept", environmentId: "env-a" }),
        card({ activityId: "removed-server", environmentId: "env-gone" }),
        card({ activityId: "no-link" }),
        card({ activityId: "unreadable", linkKnown: false }),
      ],
      savedEnvironmentIds: new Set(["env-a"]),
    });
    expect(orphans.map((entry) => entry.activityId)).toEqual(["removed-server", "no-link"]);
  });
});

describe("shouldStartLocalLiveActivity", () => {
  const base = {
    active: true,
    startToken: null,
    serverKeepsCards: true,
    cardEnvironmentIds: ["env-b", null],
    environmentId: "env-a",
  };

  it("starts a card only when the server keeps it current and cannot start one itself", () => {
    expect(shouldStartLocalLiveActivity(base)).toBe(true);
    // With a push-to-start token the server starts the card; a local one would duplicate it.
    expect(shouldStartLocalLiveActivity({ ...base, startToken: "token" })).toBe(false);
    expect(shouldStartLocalLiveActivity({ ...base, serverKeepsCards: false })).toBe(false);
    expect(shouldStartLocalLiveActivity({ ...base, cardEnvironmentIds: ["env-a"] })).toBe(false);
    expect(shouldStartLocalLiveActivity({ ...base, active: false })).toBe(false);
  });
});
