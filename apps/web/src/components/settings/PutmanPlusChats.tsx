import type { ChatBackup, ChatBackupEntry } from "@t3tools/shared/putmanPlusChats";
import { part, plural, useGT } from "gt-react";
import { useState } from "react";
import { usePutmanPlusChatSummaries } from "../../account/putmanPlus";
import {
  deleteChatBackup,
  loadChatBackup,
  useChatBackupEnabled,
} from "../../account/putmanPlusChatBackup";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";

type Gt = ReturnType<typeof useGT>;

function roleLabel(gt: Gt, role: ChatBackupEntry["role"]) {
  switch (role) {
    case "user":
      return gt`You`;
    case "assistant":
      return gt`Assistant`;
    case "plan":
      return gt`Plan`;
    case "command":
      return gt`Command`;
    case "files":
      return gt`File changed`;
    case "error":
      return gt`Error`;
  }
}

function Transcript({ backup }: { readonly backup: ChatBackup }) {
  const gt = useGT();
  return (
    <ol className="grid gap-3">
      {backup.entries.map((entry) => (
        <li key={entry.id} className="grid gap-1">
          <span className="text-xs font-medium text-muted-foreground">
            {roleLabel(gt, entry.role)}
            {entry.at ? ` · ${new Date(entry.at).toLocaleString()}` : ""}
          </span>
          <p
            className={
              entry.role === "command" || entry.role === "files"
                ? "font-mono text-xs whitespace-pre-wrap break-words"
                : "text-sm whitespace-pre-wrap break-words"
            }
          >
            {entry.text}
          </p>
        </li>
      ))}
    </ol>
  );
}

/** Chat backups from every device, readable when the host that ran them is off. */
export function PutmanPlusChats() {
  const gt = useGT();
  const chats = usePutmanPlusChatSummaries();
  const [enabled, setEnabled] = useChatBackupEnabled();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<(typeof chats)[number] | null>(null);
  const [backup, setBackup] = useState<ChatBackup | null>(null);
  const [error, setError] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? chats.filter((chat) =>
        [chat.title, chat.projectTitle ?? "", chat.environmentLabel].some((text) =>
          text.toLowerCase().includes(needle),
        ),
      )
    : chats;

  const openChat = (chat: (typeof chats)[number]) => {
    setSelected(chat);
    setBackup(null);
    setError("");
    loadChatBackup(chat.id, chat.blobId).then(setBackup, () =>
      setError(gt`Could not open this backup. Check your connection and try again.`),
    );
  };

  return (
    <div className="grid gap-2">
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSelected(null);
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <DialogTrigger render={<Button size="sm" variant="outline" />}>
            {gt`${plural(
              { count: chats.length },
              {
                one: part`${{ count: chats.length }} chat backup`,
                other: part`${{ count: chats.length }} chat backups`,
              },
            )}`}
          </DialogTrigger>
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={enabled}
              onCheckedChange={(checked) => setEnabled(checked)}
              aria-label={gt`Back up chats from this device`}
            />
            {gt`Back up chats from this device`}
          </label>
        </div>
        <DialogPopup className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{selected ? selected.title : gt`Chat backups`}</DialogTitle>
            <DialogDescription>
              {selected
                ? [selected.projectTitle, selected.environmentLabel].filter(Boolean).join(" · ")
                : gt`End-to-end encrypted copies of your chats, readable even when the computer that ran them is off.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-3">
              {selected ? (
                <>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setSelected(null)}>
                      {gt`Back to all backups`}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost-destructive"
                      onClick={() =>
                        void deleteChatBackup(selected.id, selected.blobId).then(
                          () => setSelected(null),
                          () => setError(gt`Could not delete this backup. Try again.`),
                        )
                      }
                    >
                      {gt`Delete backup`}
                    </Button>
                  </div>
                  {error ? (
                    <p role="alert" className="text-sm text-destructive">
                      {error}
                    </p>
                  ) : backup ? (
                    <Transcript backup={backup} />
                  ) : (
                    <p role="status" className="text-sm text-muted-foreground">
                      {gt`Decrypting…`}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <Input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    placeholder={gt`Search chat backups`}
                    aria-label={gt`Search chat backups`}
                  />
                  {shown.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {chats.length === 0
                        ? gt`No chat backups yet. Chats back up after each finished turn.`
                        : gt`No backups match your search.`}
                    </p>
                  ) : (
                    <ul className="grid gap-1">
                      {shown.map((chat) => (
                        <li key={chat.id}>
                          <Button
                            variant="ghost"
                            size="multiline"
                            className="w-full justify-start text-left"
                            onClick={() => openChat(chat)}
                          >
                            <span className="grid min-w-0">
                              <span className="truncate text-sm">{chat.title}</span>
                              <span className="truncate text-xs text-muted-foreground">
                                {[
                                  chat.projectTitle,
                                  chat.environmentLabel,
                                  new Date(chat.updatedAt).toLocaleString(),
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </span>
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
