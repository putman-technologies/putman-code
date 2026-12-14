import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  secondBrainBacklinks,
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
  ThreadId,
} from "@t3tools/contracts";
import {
  secondBrainKey,
  secondBrainLinkMarkup,
  type SecondBrainLink,
} from "@t3tools/shared/secondBrainLinks";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, FilePlusIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";

import { ensureLocalApi } from "~/localApi";
import { secondBrain } from "~/state/secondBrain";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { BrainNodeButton, BrainNodeList, useBrainNodeLabel } from "./BrainNodeList";
import { BrainNoteForm, BrainNoteLoader } from "./BrainNoteEditor";

export type BrainItem =
  | { readonly kind: "note"; readonly noteId: string }
  | { readonly kind: "new"; readonly title: string; readonly body: string }
  | { readonly kind: "chat"; readonly threadId: string }
  | { readonly kind: "file"; readonly name: string }
  | { readonly kind: "tag"; readonly tag: string };

export function brainItemForNode(node: SecondBrainGraphNode): BrainItem | null {
  switch (node.kind) {
    case "note":
      return node.missing
        ? { kind: "new", title: node.ref, body: "" }
        : { kind: "note", noteId: node.ref };
    case "chat":
      return { kind: "chat", threadId: node.ref };
    case "file":
      return { kind: "file", name: node.ref };
    case "tag":
      return { kind: "tag", tag: node.ref };
    case "project":
      return null;
  }
}

function brainItemForLink(graph: SecondBrainGraph, link: SecondBrainLink): BrainItem {
  switch (link.kind) {
    case "note": {
      const id = secondBrainNoteNodeId(graph, link.target);
      return id === null
        ? { kind: "new", title: link.target, body: "" }
        : { kind: "note", noteId: id.slice("note:".length) };
    }
    case "chat":
      return { kind: "chat", threadId: link.target };
    case "file":
      return { kind: "file", name: link.target };
    case "tag":
      return { kind: "tag", tag: secondBrainKey(link.target) };
  }
}

function selectedNodeId(item: BrainItem | null): string | null {
  if (!item || item.kind === "new") return null;
  return item.kind === "note"
    ? `note:${item.noteId}`
    : item.kind === "chat"
      ? `chat:${item.threadId}`
      : item.kind === "file"
        ? `file:${item.name}`
        : `tag:${item.tag}`;
}

interface LibraryProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly graph: SecondBrainGraph;
  readonly item: BrainItem | null;
  readonly onSelect: (item: BrainItem | null) => void;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly onShowMap: () => void;
}

export function BrainLibrary(props: LibraryProps) {
  const gt = useGT();
  const { graph, item, onSelect } = props;
  const selected = selectedNodeId(item);
  const open = (node: SecondBrainGraphNode) => onSelect(brainItemForNode(node));
  const byKind = (kind: SecondBrainGraphNode["kind"]) =>
    graph.nodes.filter((node) => node.kind === kind && (kind !== "note" || !node.missing));
  const section = (
    title: string,
    nodes: readonly SecondBrainGraphNode[],
    empty: string,
    action?: ReactNode,
  ) => (
    <section className="grid gap-0.5">
      <div className="flex h-7 items-center justify-between px-2">
        <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
        {action}
      </div>
      {nodes.length === 0 ? (
        <p className="px-2 pb-1 text-xs text-muted-foreground">{empty}</p>
      ) : (
        <ul className="grid gap-0.5">
          {nodes.map((node) => (
            <li key={node.id}>
              <BrainNodeButton
                node={node}
                selected={node.id === selected}
                detail={node.kind === "note" || node.count === 0 ? undefined : String(node.count)}
                onOpen={open}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav
        aria-label={gt`Second Brain contents`}
        className="grid max-h-[38dvh] shrink-0 content-start gap-3 overflow-auto border-b border-border p-2 md:max-h-none md:w-64 md:border-e md:border-b-0"
      >
        {section(
          gt`Notes`,
          byKind("note"),
          gt`No notes yet.`,
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`New note`}
            onClick={() => onSelect({ kind: "new", title: "", body: "" })}
          >
            <PlusIcon />
          </Button>,
        )}
        {section(gt`Chats`, byKind("chat"), gt`Chats in this project appear here once saved.`)}
        {section(gt`Files`, byKind("file"), gt`Files attached in chats appear here.`)}
        {section(
          gt`Tags`,
          byKind("tag").toSorted((a, b) => b.count - a.count),
          gt`Add #tags to notes to group them.`,
        )}
      </nav>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BrainPane {...props} open={open} />
      </main>
    </div>
  );
}

function BrainPane({
  item,
  open,
  ...props
}: LibraryProps & { readonly open: (node: SecondBrainGraphNode) => void }) {
  const editor = {
    environmentId: props.environmentId,
    projectId: props.projectId,
    graph: props.graph,
    onSaved: (noteId: string) => props.onSelect({ kind: "note", noteId }),
    onDeleted: () => props.onSelect(null),
    onOpenLink: (link: SecondBrainLink) => props.onSelect(brainItemForLink(props.graph, link)),
    onOpenNode: open,
    onDirtyChange: props.onDirtyChange,
  };
  switch (item?.kind) {
    case "note":
      return <BrainNoteLoader key={item.noteId} noteId={item.noteId} {...editor} />;
    case "new":
      return (
        <BrainNoteForm
          key={`new:${item.title}:${item.body}`}
          saved={{ noteId: "", title: item.title, body: item.body }}
          {...editor}
        />
      );
    case "chat":
    case "file":
    case "tag":
      return <BrainNodeView {...props} item={item} open={open} />;
    case undefined:
      return <BrainOverview {...props} item={null} open={open} />;
  }
}

function BrainOverview({
  graph,
  onSelect,
  onShowMap,
  open,
}: LibraryProps & { readonly open: (node: SecondBrainGraphNode) => void }) {
  const gt = useGT();
  const notes = graph.nodes.filter((node) => node.kind === "note" && !node.missing);
  const chats = graph.nodes.filter((node) => node.kind === "chat" && node.count > 0);
  const newNote = () => onSelect({ kind: "new", title: "", body: "" });
  if (notes.length === 0 && chats.length === 0)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{gt`Nothing saved yet`}</EmptyTitle>
          <EmptyDescription>
            {gt`New chats in this project are saved here as they happen. Write a note to keep what matters, link notes with [[Note title]], and group them with #tags.`}
          </EmptyDescription>
          <div className="mt-4 flex justify-center">
            <Button size="sm" onClick={newNote}>
              <FilePlusIcon />
              {gt`Create first note`}
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
      <div className="mx-auto grid w-full max-w-3xl gap-6 px-5 py-6">
        <div className="flex flex-wrap items-center gap-2">
          <p className="me-auto text-sm text-muted-foreground">
            {gt`${plural(
              { noteCount: notes.length },
              {
                one: part`${{ noteCount: notes.length }} note`,
                other: part`${{ noteCount: notes.length }} notes`,
              },
            )} · ${plural(
              { chatCount: chats.length },
              {
                one: part`${{ chatCount: chats.length }} saved chat`,
                other: part`${{ chatCount: chats.length }} saved chats`,
              },
            )}`}
          </p>
          <Button size="sm" variant="outline" onClick={onShowMap}>
            {gt`Open map`}
          </Button>
          <Button size="sm" onClick={newNote}>
            <FilePlusIcon />
            {gt`New note`}
          </Button>
        </div>
        {graph.truncated ? (
          <p className="text-sm text-muted-foreground">
            {gt`Only the most recent chats and files are listed. Search finds older ones.`}
          </p>
        ) : null}
        {notes.length > 0 ? (
          <BrainNodeList title={gt`Recent notes`} nodes={notes.slice(0, 8)} onOpen={open} />
        ) : null}
        {chats.length > 0 ? (
          <BrainNodeList title={gt`Recent chats`} nodes={chats.slice(0, 8)} onOpen={open} />
        ) : null}
      </div>
    </div>
  );
}

function BrainNodeView({
  environmentId,
  projectId,
  graph,
  item,
  onSelect,
  open,
}: LibraryProps & {
  readonly item: Extract<BrainItem, { kind: "chat" | "file" | "tag" }>;
  readonly open: (node: SecondBrainGraphNode) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const label = useBrainNodeLabel();
  const id = selectedNodeId(item)!;
  // An older chat can be past the map's limit; it still opens.
  const node: SecondBrainGraphNode = graph.nodes.find((candidate) => candidate.id === id) ?? {
    id,
    kind: item.kind,
    label: item.kind === "file" ? item.name : item.kind === "tag" ? item.tag : "",
    ref: item.kind === "chat" ? item.threadId : item.kind === "file" ? item.name : item.tag,
    missing: item.kind === "file",
    count: 0,
    updatedAt: null,
  };
  /** Chats that saved this file, or files this chat saved. */
  const savedWith = (direction: "source" | "target") => {
    const ids = new Set(
      graph.edges
        .filter(
          (edge) =>
            edge.kind === "file" && edge[direction === "source" ? "target" : "source"] === id,
        )
        .map((edge) => edge[direction]),
    );
    return graph.nodes.filter((candidate) => ids.has(candidate.id));
  };
  const referencedBy = secondBrainBacklinks(graph, id).filter(
    (candidate) => candidate.kind === "note",
  );
  const newNote = () =>
    onSelect({
      kind: "new",
      title: item.kind === "tag" ? "" : label(node),
      body:
        (item.kind === "tag"
          ? "#" + node.label
          : secondBrainLinkMarkup({ kind: item.kind, target: node.ref }, label(node))) + "\n\n",
    });
  return (
    <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
      <div className="mx-auto grid w-full max-w-3xl gap-6 px-5 py-5">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="me-auto min-w-0 truncate text-lg font-semibold">{label(node)}</h2>
          {item.kind === "chat" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={node.missing}
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(
                    scopeThreadRef(environmentId, item.threadId as ThreadId),
                  ),
                })
              }
            >
              <ExternalLinkIcon />
              {gt`Open chat`}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={newNote}>
            <FilePlusIcon />
            {gt`New note from this`}
          </Button>
        </header>
        {item.kind === "chat" && node.missing ? (
          <p className="text-sm text-muted-foreground">
            {gt`This chat was deleted or is not in this project. Its saved entries stay until you delete them.`}
          </p>
        ) : null}
        {item.kind === "file" ? (
          <p className="text-sm text-muted-foreground">
            {node.missing
              ? gt`No copy of this file is saved. Attach it to a chat in this project to keep it.`
              : gt`${plural(
                  { count: node.count },
                  {
                    one: part`${{ count: node.count }} saved copy`,
                    other: part`${{ count: node.count }} saved copies`,
                  },
                )} on this project's server.`}
          </p>
        ) : null}
        {referencedBy.length > 0 ? (
          <BrainNodeList
            title={item.kind === "tag" ? gt`Notes` : gt`Linked from`}
            nodes={referencedBy}
            onOpen={open}
          />
        ) : null}
        {item.kind === "file" && savedWith("source").length > 0 ? (
          <BrainNodeList title={gt`Saved in`} nodes={savedWith("source")} onOpen={open} />
        ) : null}
        {item.kind === "chat" ? (
          <>
            {savedWith("target").length > 0 ? (
              <BrainNodeList title={gt`Saved files`} nodes={savedWith("target")} onOpen={open} />
            ) : null}
            <BrainEntries
              environmentId={environmentId}
              projectId={projectId}
              threadId={item.threadId}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

export function BrainEntries({
  environmentId,
  projectId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** Without one, every saved entry in the project. */
  readonly threadId?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const [offset, setOffset] = useState(0);
  const atom = secondBrain.browse({
    environmentId,
    input: { projectId, query: "", offset, ...(threadId === undefined ? {} : { threadId }) },
  });
  const result = useAtomValue(atom);
  const deleteEntry = useAtomCommand(secondBrain.deleteEntry, { reportFailure: false });
  const remove = async (entry: { kind: string; sourceId: string }) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [
        gt`Delete this saved entry?`,
        gt`Its saved file copies are deleted too. The chat itself does not change.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const outcome = await deleteEntry({ environmentId, input: { projectId, ...entry } });
    if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome))
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not delete the entry`,
          description: secondBrainErrorMessage(squashAtomCommandFailure(outcome), m),
        }),
      );
  };
  if (result._tag === "Initial")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {gt`Loading saved work…`}
      </p>
    );
  if (result._tag === "Failure")
    return (
      <div role="alert" className="text-sm">
        {gt`Could not load saved work. Check the connection and VPS version.`}{" "}
        <Button variant="ghost" size="sm" onClick={() => registry.refresh(atom)}>
          {gt`Retry`}
        </Button>
      </div>
    );
  return (
    <section className="grid gap-4">
      <h2 className="text-xs font-medium text-muted-foreground">{gt`Saved entries`}</h2>
      {result.value.entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{gt`No saved entries yet.`}</p>
      ) : null}
      {result.value.entries.map((entry) => (
        <article
          className="grid gap-2 border-b border-border pb-4"
          key={JSON.stringify([entry.kind, entry.sourceId])}
        >
          <header className="flex items-center gap-3 text-sm">
            <strong className="me-auto">
              {entry.kind === "user"
                ? gt`You`
                : entry.kind === "assistant"
                  ? gt`Assistant`
                  : gt`Checkpoint`}
            </strong>
            <time dateTime={entry.recordedAt} className="text-muted-foreground">
              {new Date(entry.recordedAt).toLocaleString()}
            </time>
            <Button
              size="icon-xs"
              variant="ghost-destructive"
              aria-label={gt`Delete saved entry`}
              onClick={() => void remove({ kind: entry.kind, sourceId: entry.sourceId })}
            >
              <Trash2Icon />
            </Button>
          </header>
          <p className="whitespace-pre-wrap break-words text-sm leading-6">{entry.excerpt}</p>
          {entry.files.length > 0 ? (
            <ul className="list-inside list-disc text-sm">
              {entry.files.map((file) => (
                <li key={file}>{file}</li>
              ))}
            </ul>
          ) : null}
          {entry.filesPending ? <small>{gt`Saving files…`}</small> : null}
        </article>
      ))}
      <nav aria-label={gt`Saved entries`} className="flex gap-2">
        {offset > 0 ? (
          <Button variant="outline" size="sm" onClick={() => setOffset(Math.max(0, offset - 15))}>
            {gt`Previous`}
          </Button>
        ) : null}
        {result.value.hasMore ? (
          <Button variant="outline" size="sm" onClick={() => setOffset(offset + 15)}>
            {gt`Next`}
          </Button>
        ) : null}
      </nav>
    </section>
  );
}
