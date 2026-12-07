import type { OrchestrationV2ThreadTranscript } from "@t3tools/contracts";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import * as DateTime from "effect/DateTime";
import { decryptValue, encryptValue } from "./putmanPlusCrypto.ts";

/**
 * A readable copy of a thread for PutmanPlus chat backups: what was said, planned, run and
 * changed, without command output, reasoning or provider state, so a backup stays small.
 */
export interface ChatBackupEntry {
  readonly id: string;
  readonly role: "user" | "assistant" | "plan" | "command" | "files" | "error";
  readonly text: string;
  readonly at: string | null;
}

export interface ChatBackup {
  readonly version: 1;
  readonly title: string;
  readonly projectTitle: string | null;
  readonly environmentLabel: string;
  readonly updatedAt: string;
  readonly entries: readonly ChatBackupEntry[];
}

/** What every device syncs about a backup; the transcript itself is downloaded on demand. */
export interface ChatBackupSummary {
  readonly title: string;
  readonly projectTitle: string | null;
  readonly environmentLabel: string;
  readonly updatedAt: string;
  readonly entryCount: number;
  readonly blobId: string;
}

/** The synced item id for one thread on one environment. */
export const chatBackupId = (environmentId: string, threadId: string) =>
  `${environmentId}/${threadId}`.replace(/[^A-Za-z0-9._:@/+=-]/g, "-").slice(0, 200);

/** Where the encrypted transcript is stored, so the cloud never sees thread ids. */
export const chatBlobId = (itemId: string) => bytesToHex(sha256(utf8ToBytes(itemId)));

const blobAad = (id: string) => `chat-blob#${id}`;

/** Encrypts a transcript for upload; only devices holding the account key can read it. */
export const sealChatBackup = (accountKey: Uint8Array, id: string, json: string) =>
  encryptValue(accountKey, blobAad(id), json);

export const openChatBackup = (accountKey: Uint8Array, id: string, data: string): ChatBackup =>
  JSON.parse(decryptValue(accountKey, blobAad(id), data));

// Decoded transcripts carry Effect DateTimes; older or hand-built ones may carry strings.
const iso = (value: unknown) => {
  if (typeof value === "string") return value;
  return DateTime.isDateTime(value) ? DateTime.formatIso(value) : null;
};

export function chatBackupFromTranscript(
  transcript: OrchestrationV2ThreadTranscript,
  context: { readonly projectTitle: string | null; readonly environmentLabel: string },
): ChatBackup {
  const entries: ChatBackupEntry[] = [];
  for (const { visibility, item } of transcript.items) {
    // Forks repeat their parent's history; the parent has its own backup.
    if (visibility === "inherited") continue;
    const at = iso(item.completedAt ?? item.startedAt ?? item.updatedAt);
    switch (item.type) {
      case "user_message":
        if (item.text) entries.push({ id: item.id, role: "user", text: item.text, at });
        break;
      case "assistant_message":
        if (item.text && !item.streaming)
          entries.push({ id: item.id, role: "assistant", text: item.text, at });
        break;
      case "proposed_plan":
        if (item.markdown && !item.streaming)
          entries.push({ id: item.id, role: "plan", text: item.markdown, at });
        break;
      case "command_execution":
        entries.push({
          id: item.id,
          role: "command",
          text: item.exitCode === undefined ? item.input : `${item.input}\n(exit ${item.exitCode})`,
          at,
        });
        break;
      case "file_change":
        entries.push({
          id: item.id,
          role: "files",
          text:
            item.additions !== undefined || item.deletions !== undefined
              ? `${item.fileName} (+${item.additions ?? 0} −${item.deletions ?? 0})`
              : item.fileName,
          at,
        });
        break;
      case "error":
        entries.push({
          id: item.id,
          role: "error",
          text: String(item.failure.message || item.title || ""),
          at,
        });
        break;
      default:
        break;
    }
  }
  return {
    version: 1,
    title: transcript.title,
    projectTitle: context.projectTitle,
    environmentLabel: context.environmentLabel,
    updatedAt: iso(transcript.updatedAt) ?? "1970-01-01T00:00:00.000Z",
    entries,
  };
}
