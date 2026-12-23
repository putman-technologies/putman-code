import { useAtomValue } from "@effect/atom-react";
import {
  secondBrainBacklinks,
  secondBrainConflictNote,
  secondBrainDraftKey,
  secondBrainDrafts,
  secondBrainErrorMessage,
  secondBrainNoteNodeId,
} from "@t3tools/client-runtime/state/second-brain";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectId,
  SecondBrainGraph,
  SecondBrainGraphNode,
  SecondBrainNote,
} from "@t3tools/contracts";
import { secondBrainLinkMarkup, type SecondBrainLink } from "@t3tools/shared/secondBrainLinks";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react";
import { LinkIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { ensureLocalApi } from "~/localApi";
import { secondBrain } from "~/state/secondBrain";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { BrainMarkdown } from "./BrainMarkdown";
import { BrainNodeList } from "./BrainNodeList";

interface Target {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export interface BrainNoteEditorProps extends Target {
  readonly graph: SecondBrainGraph;
  readonly onSaved: (noteId: string) => void;
  readonly onDeleted: () => void;
  readonly onOpenLink: (link: SecondBrainLink) => void;
  readonly onOpenNode: (node: SecondBrainGraphNode) => void;
}

export function BrainNoteLoader({
  noteId,
  ...props
}: BrainNoteEditorProps & { readonly noteId: string }) {
  const gt = useGT();
  const m = useMessages();
  const result = useAtomValue(
    secondBrain.note({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, noteId },
    }),
  );
  if (result._tag === "Initial")
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        {gt`Loading note…`}
      </p>
    );
  if (result._tag === "Failure")
    return (
      <p role="alert" className="p-6 text-sm text-muted-foreground">
        {secondBrainErrorMessage(Cause.squash(result.cause), m)}
      </p>
    );
  return <BrainNoteForm key={noteId} saved={result.value} {...props} />;
}

export function BrainNoteForm({
  saved,
  graph,
  environmentId,
  projectId,
  onSaved,
  onDeleted,
  onOpenLink,
  onOpenNode,
}: BrainNoteEditorProps & {
  /** The stored note, or a draft with an empty id for a note not created yet. */
  readonly saved: Pick<SecondBrainNote, "noteId" | "title" | "body"> &
    Partial<Pick<SecondBrainNote, "updatedAt">>;
}) {
  const gt = useGT();
  const m = useMessages();
  const isNew = saved.noteId === "";
  const draftKeyFor = (noteId: string | null) =>
    secondBrainDraftKey({ environmentId, projectId, noteId, title: saved.title });
  const draftKey = draftKeyFor(isNew ? null : saved.noteId);
  // Edits left unsaved when this note's editor last closed (a search, another page, the map).
  const [restored] = useState(() => secondBrainDrafts.get(draftKey));
  // What is stored, and the version the edits build on: a restored draft keeps its own, so a
  // note that changed elsewhere meanwhile is caught by the save instead of overwritten.
  const [base, setBase] = useState({
    title: saved.title,
    body: saved.body,
    updatedAt: restored ? restored.baseUpdatedAt : (saved.updatedAt ?? null),
  });
  const [title, setTitle] = useState(restored?.title ?? saved.title);
  const [body, setBody] = useState(restored?.body ?? saved.body);
  const [mode, setMode] = useState<"write" | "preview">(
    saved.noteId && saved.body && !restored ? "preview" : "write",
  );
  const [busy, setBusy] = useState(false);
  const [showRestored, setShowRestored] = useState(restored !== null);
  // The stored note, when a save found it changed since these edits began.
  const [conflict, setConflict] = useState<SecondBrainNote | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  // What the fields hold now, for a save that resolves after more typing.
  const latest = useRef({
    title: restored?.title ?? saved.title,
    body: restored?.body ?? saved.body,
  });
  const saveNote = useAtomCommand(secondBrain.saveNote, { reportFailure: false });
  const canEdit = useAtomValue(secondBrain.saveNote.permissionAtom(environmentId));
  const deleteNote = useAtomCommand(secondBrain.deleteNote, { reportFailure: false });
  const dirty = isNew || title !== base.title || body !== base.body;
  /**
   * Keeps unsaved fields as a draft, or drops the draft once they match what is stored. The draft
   * outlives this editor; whoever closes it decides whether to discard it.
   */
  const keepDraft = (
    fields: { readonly title: string; readonly body: string },
    against: { readonly title: string; readonly body: string; readonly updatedAt: string | null },
  ) => {
    const unsaved = isNew
      ? fields.title.trim() !== "" || fields.body !== ""
      : fields.title !== against.title || fields.body !== against.body;
    if (unsaved) secondBrainDrafts.set(draftKey, { ...fields, baseUpdatedAt: against.updatedAt });
    else secondBrainDrafts.discard(draftKey);
  };
  const edit = (next: { title?: string; body?: string }) => {
    const nextTitle = next.title ?? title;
    const nextBody = next.body ?? body;
    if (next.title !== undefined) setTitle(nextTitle);
    if (next.body !== undefined) setBody(nextBody);
    latest.current = { title: nextTitle, body: nextBody };
    keepDraft(latest.current, base);
  };
  /** Shows `note` as stored and forgets the edits, after a conflict or on Discard. */
  const resetTo = (note: {
    readonly title: string;
    readonly body: string;
    readonly updatedAt: string | null;
  }) => {
    setBase(note);
    setTitle(note.title);
    setBody(note.body);
    latest.current = { title: note.title, body: note.body };
    setConflict(null);
    setShowRestored(false);
    secondBrainDrafts.discard(draftKey);
  };
  const fail = (heading: string, result: Parameters<typeof squashAtomCommandFailure>[0]) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: heading,
        description: secondBrainErrorMessage(squashAtomCommandFailure(result), m),
      }),
    );

  /** Saves the fields. `over` is the stored note a conflict reported, to save over it on purpose. */
  const save = async (over?: SecondBrainNote) => {
    if (busy || !canEdit || (!dirty && !over)) return;
    setBusy(true);
    const sent = { title, body };
    const baseUpdatedAt = over ? over.updatedAt : base.updatedAt;
    const result = await saveNote({
      environmentId,
      input: {
        projectId,
        noteId: isNew ? null : saved.noteId,
        ...sent,
        ...(isNew || baseUpdatedAt === null ? {} : { baseUpdatedAt }),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const current = secondBrainConflictNote(squashAtomCommandFailure(result));
      if (current) setConflict(current);
      else fail(gt`Could not save the note`, result);
      return;
    }
    const stored = result.value;
    const typedSince = latest.current.title !== sent.title || latest.current.body !== sent.body;
    setConflict(null);
    setShowRestored(false);
    setBase({ title: stored.title, body: stored.body, updatedAt: stored.updatedAt });
    if (!typedSince) {
      // The server may have normalized the title or rewritten a link to this note.
      setTitle(stored.title);
      setBody(stored.body);
      latest.current = { title: stored.title, body: stored.body };
    }
    if (isNew) {
      // The created note opens in its own editor, which picks up anything typed meanwhile.
      secondBrainDrafts.discard(draftKey);
      if (typedSince)
        secondBrainDrafts.set(draftKeyFor(stored.noteId), {
          ...latest.current,
          baseUpdatedAt: stored.updatedAt,
        });
      onSaved(stored.noteId);
      return;
    }
    keepDraft(latest.current, stored);
  };
  const remove = async () => {
    if (isNew) {
      secondBrainDrafts.discard(draftKey);
      return onDeleted();
    }
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [
        gt`Delete “${{ title: base.title }}”?`,
        gt`Links to it from other notes stay, so you can create it again.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await deleteNote({ environmentId, input: { projectId, noteId: saved.noteId } });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) fail(gt`Could not delete the note`, result);
      return;
    }
    secondBrainDrafts.discard(draftKey);
    onDeleted();
  };
  const insert = (markup: string) => {
    const element = textarea.current;
    const start = element?.selectionStart ?? body.length;
    const end = element?.selectionEnd ?? body.length;
    edit({ body: body.slice(0, start) + markup + body.slice(end) });
    setMode("write");
    // Preview has no textarea until the switch to Write renders.
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(start + markup.length, start + markup.length);
    });
  };

  const nodesOf = (kind: SecondBrainGraphNode["kind"]) =>
    graph.nodes.filter((node) => node.kind === kind && !node.missing);
  const chatTitle = (threadId: string) =>
    graph.nodes.find((node) => node.id === `chat:${threadId}`)?.label || gt`Untitled chat`;
  const linkLabel = (link: SecondBrainLink, alias: string | null) =>
    alias ??
    (link.kind === "tag"
      ? "#" + link.target
      : link.kind === "chat"
        ? chatTitle(link.target)
        : link.target);
  const linkExists = (link: SecondBrainLink) =>
    link.kind === "tag" ||
    (link.kind === "note"
      ? secondBrainNoteNodeId(graph, link.target) !== null
      : graph.nodes.some((node) => node.id === `${link.kind}:${link.target}` && !node.missing));
  const backlinks = isNew ? [] : secondBrainBacklinks(graph, `note:${saved.noteId}`);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          void save();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Input
          className="min-w-48 flex-1"
          aria-label={gt`Note title`}
          placeholder={gt`Note title`}
          maxLength={200}
          readOnly={!canEdit}
          value={title}
          onChange={(event) => edit({ title: event.target.value })}
        />
        <ToggleGroup
          aria-label={gt`Note view`}
          variant="segmented"
          value={[mode]}
          onValueChange={(next) => {
            if (next[0] === "write" || next[0] === "preview") setMode(next[0]);
          }}
        >
          <Toggle value="write">{gt`Write`}</Toggle>
          <Toggle value="preview">{gt`Preview`}</Toggle>
        </ToggleGroup>
        <Menu>
          <MenuTrigger render={<Button size="sm" variant="outline" disabled={!canEdit} />}>
            <LinkIcon />
            {gt`Link`}
          </MenuTrigger>
          <MenuPopup align="end" className="max-h-80 max-w-72">
            {(
              [
                ["note", gt`Notes`],
                ["chat", gt`Chats`],
                ["file", gt`Files`],
              ] as const
            ).map(([kind, label]) =>
              nodesOf(kind).length === 0 ? null : (
                <MenuGroup key={kind}>
                  <MenuGroupLabel>{label}</MenuGroupLabel>
                  {nodesOf(kind)
                    .filter((node) => node.ref !== saved.noteId)
                    .slice(0, 40)
                    .map((node) => (
                      <MenuItem
                        key={node.id}
                        onClick={() =>
                          insert(
                            kind === "note"
                              ? secondBrainLinkMarkup({ kind, target: node.label })
                              : secondBrainLinkMarkup(
                                  { kind, target: node.ref },
                                  node.label || chatTitle(node.ref),
                                ),
                          )
                        }
                      >
                        <span className="min-w-0 truncate">{node.label || gt`Untitled chat`}</span>
                      </MenuItem>
                    ))}
                </MenuGroup>
              ),
            )}
          </MenuPopup>
        </Menu>
        <Button
          size="sm"
          disabled={busy || !canEdit || !dirty || title.trim() === ""}
          onClick={() => void save()}
        >
          {isNew ? gt`Create note` : gt`Save`}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost-destructive"
          aria-label={isNew ? gt`Discard note` : gt`Delete note`}
          disabled={busy || (!isNew && !canEdit)}
          onClick={() => void remove()}
        >
          <Trash2Icon />
        </Button>
      </div>
      {conflict ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-border bg-warning/10 px-4 py-2 text-sm"
        >
          <p className="me-auto min-w-0">
            {gt`This note changed somewhere else since you started editing it. Keep your version, or use the saved one and lose your edits.`}
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => resetTo(conflict)}>
            {gt`Use the saved version`}
          </Button>
          <Button size="sm" disabled={busy || !canEdit} onClick={() => void save(conflict)}>
            {gt`Keep my version`}
          </Button>
        </div>
      ) : showRestored ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm text-muted-foreground"
        >
          <p className="me-auto min-w-0">{gt`Your unsaved edits to this note are back.`}</p>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              resetTo({ title: saved.title, body: saved.body, updatedAt: saved.updatedAt ?? null })
            }
          >
            {gt`Discard edits`}
          </Button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
        <div className="mx-auto grid w-full max-w-3xl gap-6 px-5 py-5">
          {isNew ? (
            <p className="text-sm text-muted-foreground">
              {gt`This note does not exist yet. Create it to keep it.`}
            </p>
          ) : null}
          {mode === "write" ? (
            <textarea
              ref={textarea}
              aria-label={gt`Note text`}
              placeholder={gt`Write in Markdown. Link notes with [[Note title]], chats and files with Link, and add #tags.`}
              className="min-h-[50vh] w-full resize-y rounded-lg border border-input bg-background p-3 font-mono text-sm leading-6 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              readOnly={!canEdit}
              value={body}
              onChange={(event) => edit({ body: event.target.value })}
            />
          ) : body.trim() ? (
            <BrainMarkdown
              body={body}
              linkLabel={linkLabel}
              linkExists={linkExists}
              onOpenLink={onOpenLink}
            />
          ) : (
            <p className="text-sm text-muted-foreground">{gt`This note is empty.`}</p>
          )}
          {backlinks.length > 0 ? (
            <BrainNodeList title={gt`Linked from`} nodes={backlinks} onOpen={onOpenNode} />
          ) : null}
        </div>
      </div>
    </div>
  );
}
