import type { NotificationResponse } from "expo-notifications";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { consumeLastNotificationResponse } from "./notificationResponseConsumer";

function tap(identifier: string) {
  return {
    notification: { request: { identifier, content: { data: {} } } },
    actionIdentifier: "tap",
  } as unknown as NotificationResponse;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("consumeLastNotificationResponse", () => {
  it("routes the tap that launched the app, then clears it", async () => {
    const response = tap("launch");
    const handleResponse = vi.fn();
    const clearLastResponse = vi.fn(() => Promise.resolve());

    await consumeLastNotificationResponse({
      getLastResponse: () => Promise.resolve(response),
      clearLastResponse,
      handleResponse,
    });

    expect(handleResponse).toHaveBeenCalledExactlyOnceWith(response);
    expect(clearLastResponse).toHaveBeenCalledOnce();
  });

  it("does nothing when the app was not launched from a notification", async () => {
    const handleResponse = vi.fn();
    const clearLastResponse = vi.fn(() => Promise.resolve());

    await consumeLastNotificationResponse({
      getLastResponse: () => Promise.resolve(null),
      clearLastResponse,
      handleResponse,
    });

    expect(handleResponse).not.toHaveBeenCalled();
    expect(clearLastResponse).not.toHaveBeenCalled();
  });

  it("reports a routing failure and keeps the response", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const clearLastResponse = vi.fn(() => Promise.resolve());

    await consumeLastNotificationResponse({
      getLastResponse: () => Promise.resolve(tap("route")),
      clearLastResponse,
      handleResponse: () => {
        throw new Error("navigation unavailable");
      },
    });

    expect(clearLastResponse).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({
        _tag: "NotificationNavigationError",
        operation: "route",
        notificationId: "route",
      }),
    );
  });

  it("reports a failed read without throwing", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await consumeLastNotificationResponse({
      getLastResponse: () => Promise.reject(new Error("module missing")),
      clearLastResponse: () => Promise.resolve(),
      handleResponse: vi.fn(),
    });

    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({ _tag: "NotificationNavigationError", operation: "read" }),
    );
  });
});
