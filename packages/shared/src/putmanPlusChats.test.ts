import type { OrchestrationV2ThreadTranscript } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { chatBackupFromTranscript, chatBackupId, chatBlobId } from "./putmanPlusChats.ts";

const base = {
  completedAt: null,
  startedAt: null,
  updatedAt: "2026-12-07T05:00:00.000Z",
  title: null,
};
let next = 0;
const row = (visibility: string, item: Record<string, unknown>) => ({
  visibility,
  item: { ...base, id: `item-${next++}`, ...item },
});

describe("chat backups", () => {
  it("keeps what was said, planned, run and changed, and drops output, reasoning and fork history", () => {
    const transcript = {
      threadId: "thread-1",
      title: "Fix the login bug",
      updatedAt: "2026-12-07T05:00:00.000Z",
      items: [
        row("inherited", { type: "user_message", text: "parent thread question" }),
        row("local", { type: "user_message", text: "Why does login fail?" }),
        row("local", { type: "reasoning", text: "secret chain of thought", streaming: false }),
        row("local", {
          type: "command_execution",
          input: "npm test",
          output: "huge log",
          exitCode: 1,
        }),
        row("local", { type: "file_change", fileName: "src/login.ts", additions: 3, deletions: 1 }),
        row("local", {
          type: "assistant_message",
          text: "Fixed the token check.",
          streaming: false,
        }),
        row("local", { type: "assistant_message", text: "partial", streaming: true }),
      ],
    } as unknown as OrchestrationV2ThreadTranscript;
    const backup = chatBackupFromTranscript(transcript, {
      projectTitle: "web",
      environmentLabel: "Laptop",
    });
    expect(backup.entries.map((entry) => [entry.role, entry.text])).toEqual([
      ["user", "Why does login fail?"],
      ["command", "npm test\n(exit 1)"],
      ["files", "src/login.ts (+3 −1)"],
      ["assistant", "Fixed the token check."],
    ]);
    expect(JSON.stringify(backup)).not.toContain("huge log");
  });

  it("derives a valid item id and an opaque blob id", () => {
    const id = chatBackupId("0c2ecf91-7689", "thread:project:743b 2c17");
    expect(id).toBe("0c2ecf91-7689/thread:project:743b-2c17");
    expect(chatBlobId(id)).toMatch(/^[a-f0-9]{64}$/);
  });
});
