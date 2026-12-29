import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  HELP_BODY_MAX_LENGTH,
  type HelpEntry,
  type HelpPost,
  type HelpThreadState,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, HandIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadShell } from "~/state/entities";
import { helpEnvironment, useOwnerName, useThreadHelp } from "~/state/help";
import { useEnvironmentPeople } from "~/state/people";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { type HelpAuthor, helpAuthor, helpRole } from "./help.logic";

/** Sends one help entry; a failure shows its own toast. Resolves true once it is saved. */
function useHelpPost(environmentId: EnvironmentId) {
  const post = useAtomCommand(helpEnvironment.post, { label: "help request" });
  return async (input: HelpPost) => (await post({ environmentId, input }))._tag === "Success";
}

/** How the viewer stands to this thread's help, from who started it. */
function useHelpRole(environmentId: EnvironmentId, threadId: ThreadId) {
  const people = useEnvironmentPeople(environmentId);
  const shell = useQuietThreadShell(scopeThreadRef(environmentId, threadId));
  return { people, role: shell === null ? null : helpRole(people, shell.createdByPersonId) };
}

function useAskLabel(environmentId: EnvironmentId) {
  const gt = useGT();
  const ownerName = useOwnerName(environmentId);
  return ownerName === "" ? gt`Ask the owner for help` : gt`Ask ${{ name: ownerName }} for help`;
}

/**
 * In a member's own thread: the way to ask the owner for help, or that it was asked. The owner
 * sees that a member asked.
 */
export function ThreadHelpHeaderControl(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const { role } = useHelpRole(props.environmentId, props.threadId);
  const help = useThreadHelp(props.environmentId, props.threadId);
  const askLabel = useAskLabel(props.environmentId);
  const [asking, setAsking] = useState(false);
  if (role === null || role === "reader") return null;
  if (help?.open === true) {
    return (
      <span
        data-testid="thread-help-requested"
        className="flex shrink-0 items-center gap-1 text-warning-foreground text-xs"
      >
        <HandIcon aria-hidden className="size-3.5" />
        {gt`Help requested`}
      </span>
    );
  }
  if (role !== "requester") return null;
  return (
    <>
      <Button
        size="xs"
        variant="ghost-muted"
        data-testid="thread-help-ask"
        onClick={() => setAsking(true)}
      >
        <HandIcon aria-hidden className="size-3.5" />
        {askLabel}
      </Button>
      <AskForHelpDialog
        environmentId={props.environmentId}
        threadId={props.threadId}
        open={asking}
        onClose={() => setAsking(false)}
      />
    </>
  );
}

function AskForHelpDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const ownerName = useOwnerName(props.environmentId);
  const askLabel = useAskLabel(props.environmentId);
  const post = useHelpPost(props.environmentId);
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [wasOpen, setWasOpen] = useState(props.open);
  if (wasOpen !== props.open) {
    setWasOpen(props.open);
    if (props.open) setBody("");
  }
  const trimmed = body.trim();
  const canSend = trimmed !== "" && !sending;
  const send = async () => {
    if (!canSend) return;
    setSending(true);
    const sent = await post({ kind: "request", threadId: props.threadId, body: trimmed });
    setSending(false);
    if (sent) props.onClose();
  };
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !sending) props.onClose();
      }}
    >
      <DialogPopup className="max-w-md" data-testid="thread-help-dialog">
        <DialogHeader>
          <DialogTitle>{askLabel}</DialogTitle>
          <DialogDescription>
            {ownerName === ""
              ? gt`The owner gets an alert on their phone and computer, and answers with notes in this thread. Your agent doesn't see any of it.`
              : gt`${{ name: ownerName }} gets an alert on their phone and computer, and answers with notes in this thread. Your agent doesn't see any of it.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              <T>What do you need help with?</T>
            </span>
            <Textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={4}
              dir="auto"
              maxLength={HELP_BODY_MAX_LENGTH}
              disabled={sending}
              autoFocus
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                event.preventDefault();
                void send();
              }}
            />
          </label>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={sending} onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!canSend} onClick={() => void send()}>
            {sending
              ? gt`Sending…`
              : ownerName === ""
                ? gt`Send to the owner`
                : gt`Send to ${{ name: ownerName }}`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function useAuthorLabels() {
  const gt = useGT();
  return {
    asked: (author: HelpAuthor) => {
      switch (author.kind) {
        case "you":
          return author.agent ? gt`Your agent asked for help` : gt`You asked for help`;
        case "owner":
          return author.name === ""
            ? gt`The owner asked for help`
            : gt`${{ name: author.name }} asked for help`;
        case "person":
          return author.agent
            ? gt`${{ name: author.name }}'s agent asked for help`
            : gt`${{ name: author.name }} asked for help`;
      }
    },
    name: (author: HelpAuthor) => {
      switch (author.kind) {
        case "you":
          return author.agent ? gt`Your agent` : gt`You`;
        case "owner":
          return author.name === "" ? gt`Owner` : author.name;
        case "person":
          return author.agent ? gt`${{ name: author.name }}'s agent` : author.name;
      }
    },
  };
}

/**
 * A thread's newest help request with its notes, at the end of the timeline. Open: the owner and
 * the member add notes or mark it solved. Solved: folded to one line.
 */
export function ThreadHelpCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly help: HelpThreadState;
}) {
  const gt = useGT();
  const { people, role } = useHelpRole(props.environmentId, props.threadId);
  const ownerName = useOwnerName(props.environmentId);
  const labels = useAuthorLabels();
  const [expanded, setExpanded] = useState(false);
  const { help } = props;
  const author = (entry: HelpEntry) => helpAuthor(entry, people, ownerName);
  const canWrite = help.open && (role === "owner" || role === "requester");
  const showBody = help.open || expanded;
  return (
    <section
      data-testid="thread-help-card"
      aria-label={gt`Help request`}
      className={cn(
        "flex min-w-0 flex-col rounded-xl border bg-card p-1",
        help.open ? "border-warning/40" : "border-border/60",
      )}
    >
      <div className="flex min-h-9 min-w-0 items-center gap-2 px-2.5 pb-1">
        {help.open ? (
          <HandIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
        ) : (
          <CheckIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
        )}
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {labels.asked(author(help.request))}
        </h3>
        <span className="shrink-0 text-xs text-muted-foreground">
          {help.open ? (
            <RelativeTime timestamp={help.request.createdAt} />
          ) : help.solved === null ? null : (
            gt`Solved by ${{ name: labels.name(author(help.solved)) }}`
          )}
        </span>
        {help.open ? null : (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-expanded={expanded}
            aria-label={expanded ? gt`Hide the request` : gt`Show the request`}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
            />
          </Button>
        )}
      </div>
      {showBody ? (
        <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-background px-2.5 pt-2 pb-2.5">
          <p dir="auto" className="min-w-0 px-1 text-sm whitespace-pre-wrap text-foreground">
            {help.request.body}
          </p>
          {help.notes.length === 0 ? null : (
            <ol className="flex min-w-0 flex-col gap-2 border-border/60 border-t px-1 pt-2">
              {help.notes.map((note) => (
                <li key={note.entryId} className="min-w-0">
                  <div className="flex items-baseline gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{labels.name(author(note))}</span>
                    <RelativeTime timestamp={note.createdAt} />
                  </div>
                  <p dir="auto" className="text-sm whitespace-pre-wrap text-foreground">
                    {note.body}
                  </p>
                </li>
              ))}
            </ol>
          )}
          {canWrite ? (
            <HelpNoteComposer
              environmentId={props.environmentId}
              threadId={props.threadId}
              role={role}
            />
          ) : help.open ? (
            <p className="px-1 text-xs text-muted-foreground">
              <T>Only the person who started this thread and the owner can answer here.</T>
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function HelpNoteComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly role: "owner" | "requester";
}) {
  const gt = useGT();
  const post = useHelpPost(props.environmentId);
  const [body, setBody] = useState("");
  const [sending, setSending] = useState<"note" | "solved" | null>(null);
  const trimmed = body.trim();
  const addNote = async () => {
    if (trimmed === "" || sending !== null) return;
    setSending("note");
    if (await post({ kind: "note", threadId: props.threadId, body: trimmed })) setBody("");
    setSending(null);
  };
  const solve = async () => {
    if (sending !== null) return;
    setSending("solved");
    // A note typed but not added goes in first, so it is not lost.
    const noted =
      trimmed === "" || (await post({ kind: "note", threadId: props.threadId, body: trimmed }));
    if (noted && (await post({ kind: "solved", threadId: props.threadId }))) setBody("");
    setSending(null);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 px-1">
      <Textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={2}
        dir="auto"
        maxLength={HELP_BODY_MAX_LENGTH}
        disabled={sending !== null}
        aria-label={gt`Add a note`}
        placeholder={
          props.role === "owner"
            ? gt`Add a note. Only people read it, not the agent.`
            : gt`Add a note for the owner. Your agent doesn't read it.`
        }
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          void addNote();
        }}
      />
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Button
          type="button"
          variant="ghost-muted"
          disabled={sending !== null}
          onClick={() => void solve()}
        >
          <CheckIcon aria-hidden className="size-3.5" />
          {sending === "solved" ? gt`Marking solved…` : gt`Mark solved`}
        </Button>
        <Button
          type="button"
          disabled={trimmed === "" || sending !== null}
          onClick={() => void addNote()}
        >
          {sending === "note" ? gt`Adding…` : gt`Add note`}
        </Button>
      </div>
    </div>
  );
}
