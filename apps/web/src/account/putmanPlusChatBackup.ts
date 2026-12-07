import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  chatBackupFromTranscript,
  chatBackupId,
  chatBlobId,
  type ChatBackup,
  type ChatBackupSummary,
} from "@t3tools/shared/putmanPlusChats";
import { decryptValue, encryptValue } from "@t3tools/shared/putmanPlusCrypto";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, useLocalStorage } from "../hooks/useLocalStorage";
import { appAtomRegistry, subscribeAtomChanges } from "../rpc/atomRegistry";
import { readProjects } from "../state/entities";
import { readEnvironment } from "../state/environments";
import { orchestrationEnvironment } from "../state/orchestration";
import { environmentThreadShells } from "../state/threads";
import { putmanPlus, readChatSummaries, writeChatSummary } from "./putmanPlus";

const enabledKey = "putmancode:putmanplus:chat-backup";
// The upload limit is 5 MB of ciphertext; base64 and the nonce add about a third.
const MAX_BACKUP_JSON = 3_500_000;
const blobAad = (id: string) => `chat-blob#${id}`;

const isEnabled = () => readLocalStorageValue(enabledKey, true, Schema.Boolean);

/** Whether this device backs up chats from the hosts it connects to. */
export const useChatBackupEnabled = () => useLocalStorage(enabledKey, true, Schema.Boolean);

const time = (value: string) => {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

// Threads with nothing worth keeping yet, by the update time that was checked.
const empty = new Map<string, string>();

/** Threads whose latest finished turn is newer than their backup. */
function staleThreads(shells: ReadonlyArray<EnvironmentThreadShell>) {
  const summaries = readChatSummaries();
  return shells.filter((shell) => {
    if (shell.latestRun && shell.latestRun.completedAt === null) return false;
    const id = chatBackupId(shell.environmentId, shell.id);
    if (empty.get(id) === shell.updatedAt) return false;
    const summary = summaries.get(id);
    return !summary || time(summary.updatedAt) < time(shell.updatedAt);
  });
}

async function backUp(shell: EnvironmentThreadShell) {
  const plus = putmanPlus();
  const accountKey = plus.accountKey();
  if (!accountKey) return;
  const result = await runAtomCommand(
    appAtomRegistry,
    orchestrationEnvironment.threadTranscript,
    { environmentId: shell.environmentId, input: { threadId: shell.id } },
    { label: "Back up chat to PutmanPlus", reportFailure: false },
  );
  if (result._tag === "Failure") return;
  const project = readProjects().find(
    (candidate) =>
      candidate.environmentId === shell.environmentId && candidate.id === shell.projectId,
  );
  const backup = chatBackupFromTranscript(result.value, {
    projectTitle: project?.title ?? null,
    environmentLabel: readEnvironment(shell.environmentId)?.label ?? "",
  });
  const id = chatBackupId(shell.environmentId, shell.id);
  if (backup.entries.length === 0) {
    empty.set(id, shell.updatedAt);
    return;
  }
  const json = JSON.stringify(backup);
  if (json.length > MAX_BACKUP_JSON) return;
  const blobId = chatBlobId(id);
  await plus.putChatBlob(blobId, encryptValue(accountKey, blobAad(id), json));
  const summary: ChatBackupSummary = {
    title: backup.title,
    projectTitle: backup.projectTitle,
    environmentLabel: backup.environmentLabel,
    // The shell's time, so the next comparison sees this backup as current.
    updatedAt: shell.updatedAt,
    entryCount: backup.entries.length,
    blobId,
  };
  writeChatSummary(id, summary);
}

let queue: EnvironmentThreadShell[] = [];
let draining = false;

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length > 0) {
      const status = putmanPlus().getStatus();
      if (status.state === "signedOut" || status.keys !== "ready" || !isEnabled()) break;
      const shell = queue.shift()!;
      await backUp(shell).catch(() => undefined);
    }
  } finally {
    draining = false;
  }
}

function scan() {
  const status = putmanPlus().getStatus();
  if (status.state === "signedOut" || status.keys !== "ready" || !isEnabled()) return;
  queue = staleThreads(appAtomRegistry.get(environmentThreadShells.threadShellsAtom));
  void drain();
}

let debounce: ReturnType<typeof setTimeout> | null = null;
const scheduleScan = () => {
  if (debounce) clearTimeout(debounce);
  // Wait for a burst of thread updates to settle before fetching transcripts.
  debounce = setTimeout(scan, 10_000);
};

let started = false;
export function startChatBackups() {
  if (started) return;
  started = true;
  subscribeAtomChanges(environmentThreadShells.threadShellsAtom, scheduleScan);
  putmanPlus().subscribe(scheduleScan);
  scheduleScan();
}

/** Downloads and decrypts one backup; only devices that hold the account key can. */
export async function loadChatBackup(id: string, blobId: string): Promise<ChatBackup> {
  const plus = putmanPlus();
  const accountKey = plus.accountKey();
  if (!accountKey) throw new Error("Unlock PutmanPlus to read chat backups.");
  return JSON.parse(decryptValue(accountKey, blobAad(id), await plus.getChatBlob(blobId)));
}

export async function deleteChatBackup(id: string, blobId: string) {
  await putmanPlus().deleteChatBlob(blobId);
  writeChatSummary(id, null);
}
