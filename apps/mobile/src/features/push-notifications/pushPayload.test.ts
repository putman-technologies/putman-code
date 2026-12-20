import { PUSH_DATA_KIND_KEY, PUSH_KIND_AGENT_ALERT, PUSH_KIND_TEST } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  pushDataFromNotification,
  pushDeepLinkFromNotification,
  routePushResponseOnce,
  threadDeepLinkOnScreen,
} from "./pushPayload";

function notification(content: Record<string, unknown>, trigger?: unknown, identifier = "n-1") {
  return { request: { identifier, content, trigger } };
}

function response(content: Record<string, unknown>, identifier = "n-1") {
  return { notification: notification(content, undefined, identifier), actionIdentifier: "tap" };
}

const ALERT_DATA = {
  [PUSH_DATA_KIND_KEY]: PUSH_KIND_AGENT_ALERT,
  deepLink: "/threads/env-1/thread-1",
  environmentId: "env-1",
  threadId: "thread-1",
  phase: "completed",
};

describe("pushDeepLinkFromNotification", () => {
  it("reads the deep link the server sends in the FCM data", () => {
    expect(pushDeepLinkFromNotification(notification({ data: ALERT_DATA }))).toBe(
      "/threads/env-1/thread-1",
    );
  });

  it("reads an iPhone alert, whose data expo-notifications takes from the payload's body", () => {
    // iOS hands over `userInfo.body` as `content.data` for a notification from APNs.
    const iphone = notification(
      { title: "Fix iPhone notifications", data: ALERT_DATA },
      { type: "push", payload: { aps: { "thread-id": "thread-1" }, body: ALERT_DATA } },
    );
    expect(pushDeepLinkFromNotification(iphone)).toBe("/threads/env-1/thread-1");
  });

  it("encodes each part one way, whatever the server encoded", () => {
    expect(
      pushDeepLinkFromNotification(notification({ data: { deepLink: "/threads/env%3A1/t 1" } })),
    ).toBe("/threads/env%3A1/t%201");
  });

  it("builds the deep link from the ids when the link is missing or malformed", () => {
    for (const deepLink of [
      undefined,
      "/settings",
      "//evil.example/threads/a/b",
      "/threads/a",
      "/threads/a/b/c",
      "/threads/a/b?x=1",
      "https://app.example/threads/a/b",
      " /threads/a/b",
    ]) {
      expect(
        pushDeepLinkFromNotification(
          notification({ data: { deepLink, environmentId: "env 2", threadId: "thread-2" } }),
        ),
      ).toBe("/threads/env%202/thread-2");
    }
  });

  it("opens nothing for the test notification, which names no chat", () => {
    expect(
      pushDeepLinkFromNotification(
        notification({ data: { [PUSH_DATA_KIND_KEY]: PUSH_KIND_TEST } }),
      ),
    ).toBeNull();
  });

  it("opens nothing when the data is absent or names an empty chat", () => {
    expect(pushDeepLinkFromNotification(notification({}))).toBeNull();
    expect(pushDeepLinkFromNotification(null)).toBeNull();
    expect(
      pushDeepLinkFromNotification(notification({ data: { environmentId: "", threadId: "t" } })),
    ).toBeNull();
  });

  it("reads data Android delivered stringified", () => {
    expect(pushDeepLinkFromNotification(notification({ data: JSON.stringify(ALERT_DATA) }))).toBe(
      "/threads/env-1/thread-1",
    );
  });

  it("reads data nested under data or body, as a string or an object", () => {
    for (const data of [
      { data: ALERT_DATA },
      { data: JSON.stringify(ALERT_DATA) },
      { body: JSON.stringify(ALERT_DATA), message: "Agent finished" },
    ]) {
      expect(pushDeepLinkFromNotification(notification({ data }))).toBe("/threads/env-1/thread-1");
    }
  });

  it("reads a content dataString expo-notifications left unparsed", () => {
    expect(
      pushDeepLinkFromNotification(notification({ dataString: JSON.stringify(ALERT_DATA) })),
    ).toBe("/threads/env-1/thread-1");
  });

  it("reads the remote message's data when the content has none of it", () => {
    expect(
      pushDeepLinkFromNotification(
        notification(
          { data: { "google.message_id": "0:1" } },
          { type: "push", remoteMessage: { data: ALERT_DATA } },
        ),
      ),
    ).toBe("/threads/env-1/thread-1");
  });

  it("ignores malformed JSON and non-object data", () => {
    expect(pushDataFromNotification(notification({ data: "{not json" }))).toBeNull();
    expect(pushDataFromNotification(notification({ data: ["/threads/a/b"] }))).toBeNull();
    expect(pushDeepLinkFromNotification(notification({ data: { body: "Agent finished" } }))).toBe(
      null,
    );
  });
});

describe("threadDeepLinkOnScreen", () => {
  it("returns the chat path in the same form as a notification's deep link", () => {
    expect(threadDeepLinkOnScreen("/threads/env-1/thread-1")).toBe("/threads/env-1/thread-1");
    expect(threadDeepLinkOnScreen("/threads/env-1/thread-1/")).toBe("/threads/env-1/thread-1");
    expect(threadDeepLinkOnScreen("/threads/env%3a1/t%201?draft=1")).toBe(
      pushDeepLinkFromNotification(notification({ data: { deepLink: "/threads/env:1/t 1" } })),
    );
  });

  it("returns null when a page other than the chat is on screen", () => {
    expect(threadDeepLinkOnScreen("/")).toBeNull();
    expect(threadDeepLinkOnScreen("/settings/organization")).toBeNull();
    expect(threadDeepLinkOnScreen("/threads/env-1/thread-1/terminal")).toBeNull();
  });
});

describe("routePushResponseOnce", () => {
  it("opens the tapped chat once, though the listener and cold-start read both report it", () => {
    const navigate = vi.fn();
    const handledResponseIds = new Set<string>();
    const tap = response({ data: ALERT_DATA }, "n-1");

    routePushResponseOnce({ handledResponseIds, response: tap, navigate });
    routePushResponseOnce({ handledResponseIds, response: tap, navigate });
    routePushResponseOnce({
      handledResponseIds,
      response: response({ data: { ...ALERT_DATA, deepLink: "/threads/env-1/thread-2" } }, "n-2"),
      navigate,
    });

    expect(navigate.mock.calls).toEqual([["/threads/env-1/thread-1"], ["/threads/env-1/thread-2"]]);
  });

  it("does nothing for a tap on the test notification", () => {
    const navigate = vi.fn();
    routePushResponseOnce({
      handledResponseIds: new Set(),
      response: response({ data: { [PUSH_DATA_KIND_KEY]: PUSH_KIND_TEST } }),
      navigate,
    });
    expect(navigate).not.toHaveBeenCalled();
  });
});
