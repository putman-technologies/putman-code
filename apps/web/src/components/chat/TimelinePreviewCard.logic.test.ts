import { MessageId, type OrchestrationV2TurnItem, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import type { ChatMessage } from "../../types";
import {
  deriveTimelinePreviewCards,
  matchPreviewSession,
  previewCardAddress,
  previewCardOfToolItem,
} from "./TimelinePreviewCard.logic";

const toolItem = (fields: {
  toolName: string;
  input: unknown;
  status?: OrchestrationV2TurnItem["status"];
}) =>
  ({
    type: "dynamic_tool",
    status: "completed",
    ...fields,
  }) as unknown as OrchestrationV2TurnItem;

const runA = RunId.make("run-a");
const runB = RunId.make("run-b");

const work = (id: string, runId: RunId, item: OrchestrationV2TurnItem): TimelineEntry => ({
  id,
  kind: "work",
  createdAt: "2026-12-28T00:00:00.000Z",
  entry: { id, runId, structuredPayload: item } as unknown as WorkLogEntry,
});

const message = (
  id: string,
  runId: RunId,
  role: ChatMessage["role"] = "assistant",
): TimelineEntry => ({
  id,
  kind: "message",
  createdAt: "2026-12-28T00:00:00.000Z",
  message: { id: MessageId.make(id), role, runId, text: "", streaming: false } as ChatMessage,
});

const session = (tabId: string, url: string | null) => ({
  tabId,
  navStatus:
    url === null ? ({ _tag: "Idle" } as const) : ({ _tag: "Success", url, title: "Page" } as const),
});

describe("previewCardOfToolItem", () => {
  it("reads a website preview_open opened", () => {
    expect(
      previewCardOfToolItem(
        toolItem({
          toolName: "mcp__t3-code__preview_open",
          input: { url: "https://example.com/a" },
        }),
      ),
    ).toEqual({
      target: { kind: "url", url: "https://example.com/a" },
      tabId: null,
      refreshed: false,
    });
  });

  it("reads a dev server port and the tab preview_navigate named", () => {
    expect(
      previewCardOfToolItem(
        toolItem({
          toolName: "preview_navigate",
          input: { tabId: "tab-1", target: { kind: "environment-port", port: 5173 } },
        }),
      ),
    ).toEqual({ target: { kind: "port", port: 5173 }, tabId: "tab-1", refreshed: true });
  });

  it("ignores failed calls, other tools and addresses that are not web pages", () => {
    expect(
      previewCardOfToolItem(
        toolItem({ toolName: "preview_open", input: { url: "https://a.dev" }, status: "failed" }),
      ),
    ).toBeNull();
    expect(
      previewCardOfToolItem(toolItem({ toolName: "preview_status", input: { tabId: "tab-1" } })),
    ).toBeNull();
    expect(
      previewCardOfToolItem(toolItem({ toolName: "preview_open", input: { url: "file:///etc" } })),
    ).toBeNull();
    expect(
      previewCardOfToolItem(
        toolItem({
          toolName: "preview_open",
          input: { target: { kind: "environment-port", port: 0 } },
        }),
      ),
    ).toBeNull();
    expect(previewCardOfToolItem(undefined)).toBeNull();
  });
});

describe("deriveTimelinePreviewCards", () => {
  it("puts each run's last preview under its last assistant message", () => {
    const cards = deriveTimelinePreviewCards([
      message("user-1", runA, "user"),
      work("w1", runA, toolItem({ toolName: "preview_open", input: { url: "https://a.dev/1" } })),
      message("a-1", runA),
      work(
        "w2",
        runA,
        toolItem({ toolName: "preview_navigate", input: { url: "https://a.dev/2" } }),
      ),
      message("a-2", runA),
      message("b-1", runB),
    ]);
    expect([...cards.keys()]).toEqual([MessageId.make("a-2")]);
    expect(cards.get(MessageId.make("a-2"))?.target).toEqual({
      kind: "url",
      url: "https://a.dev/2",
    });
  });

  it("has no card for a run without a message", () => {
    expect(
      deriveTimelinePreviewCards([
        work("w1", runA, toolItem({ toolName: "preview_open", input: { url: "https://a.dev" } })),
      ]).size,
    ).toBe(0);
  });
});

describe("matchPreviewSession", () => {
  const sessions = [
    session("tab-1", "http://localhost:5173/settings"),
    session("tab-2", "https://example.com/docs"),
    session("tab-3", null),
  ];

  it("prefers the tab the call named", () => {
    expect(
      matchPreviewSession(
        {
          target: { kind: "url", url: "https://example.com/docs" },
          tabId: "tab-3",
          refreshed: false,
        },
        sessions,
      )?.tabId,
    ).toBe("tab-3");
  });

  it("finds a tab by address, then by origin", () => {
    expect(
      matchPreviewSession(
        { target: { kind: "url", url: "https://example.com/docs" }, tabId: null, refreshed: false },
        sessions,
      )?.tabId,
    ).toBe("tab-2");
    expect(
      matchPreviewSession(
        {
          target: { kind: "url", url: "https://example.com/other" },
          tabId: null,
          refreshed: false,
        },
        sessions,
      )?.tabId,
    ).toBe("tab-2");
  });

  it("finds a dev server tab by port, and none once it is closed", () => {
    const card = { target: { kind: "port", port: 5173 }, tabId: null, refreshed: false } as const;
    expect(matchPreviewSession(card, sessions)?.tabId).toBe("tab-1");
    expect(matchPreviewSession(card, [session("tab-2", "https://example.com")])).toBeNull();
  });
});

describe("previewCardAddress", () => {
  it("shows the live address, else what the agent asked for", () => {
    const card = { target: { kind: "port", port: 3000 }, tabId: null, refreshed: false } as const;
    expect(previewCardAddress(card, null)).toBe("localhost:3000");
    expect(previewCardAddress(card, session("tab-1", "http://localhost:3000/home"))).toBe(
      "http://localhost:3000/home",
    );
  });
});
