import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type HelpAuthor,
  helpAuthor,
  helpAuthorName,
  helpPersonName,
  helpRole,
} from "@t3tools/client-runtime/state/help";
import {
  type EnvironmentId,
  HELP_BODY_MAX_LENGTH,
  type HelpEntry,
  type HelpPerson,
  type HelpPost,
  type HelpThreadState,
  type PersonId,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronDownIcon, HandIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadShell } from "~/state/entities";
import { helpEnvironment, useOwnerName, useThreadHelp, useThreadSharedWith } from "~/state/help";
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
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Textarea } from "../ui/textarea";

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
 * In the viewer's own thread: who it is shared with, and for a member the way to ask the owner for
 * help. Everyone in it sees that help was asked for.
 */
export function ThreadHelpHeaderControl(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const { people, role } = useHelpRole(props.environmentId, props.threadId);
  const help = useThreadHelp(props.environmentId, props.threadId);
  const sharedWith = useThreadSharedWith(props.environmentId, props.threadId);
  const askLabel = useAskLabel(props.environmentId);
  const [asking, setAsking] = useState(false);
  if (role === null || role === "reader") return null;
  const shared =
    role === "requester" && sharedWith.length > 0 ? (
      <ThreadSharedWith {...props} sharedWith={sharedWith} />
    ) : null;
  if (help?.open === true) {
    if (shared !== null) return shared;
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
  // The owner has no one to ask by default; they tag people from the message box.
  if (role !== "requester" || people?.selfPersonId === undefined) return shared;
  return (
    <>
      {shared}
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

/** Names who a tag shared this thread with, and lets its starter make it private from them again. */
function ThreadSharedWith(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly sharedWith: ReadonlyArray<HelpPerson>;
}) {
  const gt = useGT();
  const m = useMessages();
  const people = useEnvironmentPeople(props.environmentId);
  const ownerName = useOwnerName(props.environmentId);
  const untag = useAtomCommand(helpEnvironment.untag, { label: "stop sharing a thread" });
  const [removing, setRemoving] = useState(false);
  const shared = props.sharedWith.map((person) => ({
    person,
    name: helpPersonName(person, people, ownerName, m),
  }));
  const remove = async (person: HelpPerson) => {
    setRemoving(true);
    await untag({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, person },
    });
    setRemoving(false);
  };
  return (
    <Popover>
      <PopoverTrigger
        render={<Button size="xs" variant="ghost-muted" data-testid="thread-shared-with" />}
      >
        <UsersIcon aria-hidden className="size-3.5" />
        {shared.length === 1
          ? gt`Shared with ${{ name: shared[0]!.name }}`
          : gt`Shared with ${{ count: shared.length }} people`}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-72">
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            <T>They can read this whole thread and leave notes. They can't message your agent.</T>
          </p>
          <ul className="flex flex-col gap-1">
            {shared.map(({ person, name }) => (
              <li key={person ?? "owner"} className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={removing}
                  aria-label={gt`Stop sharing with ${{ name }}`}
                  onClick={() => void remove(person)}
                >
                  <T>Remove</T>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Takes the message box's place in a thread someone else started and tagged the viewer in. What
 * they write reaches the thread's people as a note, never the agent, which is its starter's.
 */
export function SharedThreadReply(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly createdByPersonId: PersonId | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const people = useEnvironmentPeople(props.environmentId);
  const ownerName = useOwnerName(props.environmentId);
  const post = useHelpPost(props.environmentId);
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const starter = helpPersonName(props.createdByPersonId, people, ownerName, m);
  const trimmed = body.trim();
  const canSend = trimmed !== "" && !sending;
  const send = async () => {
    if (!canSend) return;
    setSending(true);
    // `to` lets this open a new request or join the open one.
    if (await post({ kind: "request", threadId: props.threadId, body: trimmed, to: [] })) {
      setBody("");
    }
    setSending(false);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 p-3" data-testid="shared-thread-reply">
      <Textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={2}
        dir="auto"
        maxLength={HELP_BODY_MAX_LENGTH}
        disabled={sending}
        aria-label={gt`Reply to ${{ name: starter }}`}
        placeholder={gt`Reply to ${{ name: starter }}`}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void send();
        }}
      />
      <div className="flex min-w-0 items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {gt`${{ name: starter }} shared this thread with you. Replies go to people, not the agent.`}
        </p>
        <Button size="sm" disabled={!canSend} onClick={() => void send()}>
          {sending ? gt`Sending…` : gt`Send`}
        </Button>
      </div>
    </div>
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
  const m = useMessages();
  return {
    asked: (author: HelpAuthor) => {
      switch (author.kind) {
        case "you":
          return author.agent ? gt`Your agent asked for help` : gt`You asked`;
        case "owner":
          return author.name === ""
            ? gt`The owner asked you`
            : gt`${{ name: author.name }} asked you`;
        case "person":
          return author.agent
            ? gt`${{ name: author.name }}'s agent asked for help`
            : gt`${{ name: author.name }} asked for help`;
      }
    },
    name: (author: HelpAuthor) => helpAuthorName(author, m),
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
  const canWrite = help.open && (role === "answerer" || role === "requester");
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
              // Someone tagged here writes in the message box's place instead.
              writesBelow={role === "answerer" && people?.privateThreads === true}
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
  readonly role: "answerer" | "requester";
  readonly writesBelow: boolean;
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
      {props.writesBelow ? null : (
        <Textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={2}
          dir="auto"
          maxLength={HELP_BODY_MAX_LENGTH}
          disabled={sending !== null}
          aria-label={gt`Add a note`}
          placeholder={
            props.role === "answerer"
              ? gt`Add a note. Only people read it, not the agent.`
              : gt`Add a note. Your agent doesn't read it.`
          }
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            void addNote();
          }}
        />
      )}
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
        {props.writesBelow ? null : (
          <Button
            type="button"
            disabled={trimmed === "" || sending !== null}
            onClick={() => void addNote()}
          >
            {sending === "note" ? gt`Adding…` : gt`Add note`}
          </Button>
        )}
      </div>
    </div>
  );
}
