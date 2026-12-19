import { PUSH_DATA_KIND_KEY, PUSH_KIND_TEST } from "@t3tools/contracts";
import type { Notification } from "expo-notifications";
import { describe, expect, it } from "vite-plus/test";

import { foregroundPushBehavior } from "./foregroundPushBehavior";

function alert(data: Record<string, unknown>): Notification {
  return {
    date: 0,
    request: {
      identifier: "n-1",
      content: { title: "Agent finished", subtitle: null, body: null, data },
      trigger: null,
    },
  } as unknown as Notification;
}

const shown = {
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: false,
};
const quiet = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

describe("foregroundPushBehavior", () => {
  it("shows a banner with sound when no chat is on screen", () => {
    expect(foregroundPushBehavior(alert({ deepLink: "/threads/env/t1" }), null)).toEqual(shown);
  });

  it("shows a banner with sound for another chat", () => {
    expect(
      foregroundPushBehavior(alert({ deepLink: "/threads/env/t1" }), "/threads/env/t2"),
    ).toEqual(shown);
  });

  it("stays quiet for the chat already on screen", () => {
    expect(
      foregroundPushBehavior(alert({ deepLink: "/threads/env/t1" }), "/threads/env/t1"),
    ).toEqual(quiet);
    expect(
      foregroundPushBehavior(alert({ environmentId: "env", threadId: "t1" }), "/threads/env/t1"),
    ).toEqual(quiet);
  });

  it("always shows the test notification, which names no chat", () => {
    expect(
      foregroundPushBehavior(alert({ [PUSH_DATA_KIND_KEY]: PUSH_KIND_TEST }), "/threads/env/t1"),
    ).toEqual(shown);
  });
});
