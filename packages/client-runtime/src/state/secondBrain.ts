import {
  WS_METHODS,
  type SecondBrainErrorReason,
  type SecondBrainGraph,
  type SecondBrainGraphNode,
  type SecondBrainNote,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import { secondBrainKey } from "@t3tools/shared/secondBrainLinks";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

/**
 * Second Brain reads and edits for one environment. Every edit bumps that environment's
 * revision, so each graph, note, page and search read there refetches once.
 */
export function createSecondBrainAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const revision = Atom.family((_environmentId: string) => Atom.make(0).pipe(Atom.keepAlive));
  const refreshTrigger = ({ environmentId }: { readonly environmentId: string }) =>
    revision(environmentId);
  const query = <Tag extends Parameters<typeof createEnvironmentRpcQueryAtomFamily>[1]["tag"]>(
    tag: Tag,
    label: string,
  ) => createEnvironmentRpcQueryAtomFamily(runtime, { tag, label, staleTimeMs: 0, refreshTrigger });
  const scheduler = createAtomCommandScheduler();
  const command = <
    Tag extends
      | typeof WS_METHODS.brainSaveNote
      | typeof WS_METHODS.brainDeleteNote
      | typeof WS_METHODS.brainDeleteEntry
      | typeof WS_METHODS.brainClear,
  >(
    tag: Tag,
    label: string,
  ) =>
    createEnvironmentRpcCommand(runtime, {
      tag,
      label,
      scheduler,
      // A rename rewrites other notes, so edits to one environment's notes run in order.
      concurrency: {
        mode: "serial" as const,
        key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
      },
      onSettled: (target, registry) =>
        Effect.sync(() => registry.update(revision(target.environmentId), (value) => value + 1)),
    });
  return {
    graph: query(WS_METHODS.brainGraph, "second-brain:graph"),
    note: query(WS_METHODS.brainNote, "second-brain:note"),
    browse: query(WS_METHODS.brainBrowse, "second-brain:browse"),
    search: query(WS_METHODS.brainSearch, "second-brain:search"),
    saveNote: command(WS_METHODS.brainSaveNote, "second-brain:save-note"),
    deleteNote: command(WS_METHODS.brainDeleteNote, "second-brain:delete-note"),
    deleteEntry: command(WS_METHODS.brainDeleteEntry, "second-brain:delete-entry"),
    clear: command(WS_METHODS.brainClear, "second-brain:clear"),
  };
}

const errorMessages = {
  disabled: msg("Second Brain is turned off for this project."),
  "not-found": msg("That item is no longer in Second Brain."),
  "invalid-title": msg(
    "Note titles cannot be empty or contain [ ] | # or start with chat: or file:.",
  ),
  "title-taken": msg("Another note already has this title."),
  unavailable: msg("Second Brain could not save or load this. Try again."),
  conflict: msg("This note changed somewhere else since you started editing it."),
} satisfies Record<SecondBrainErrorReason, string>;

/** The sentence for a Second Brain failure; any other error reads as `unavailable`. */
export function secondBrainErrorMessage(error: unknown, resolve: M = mFallback): string {
  const reason =
    typeof error === "object" && error !== null && "reason" in error ? error.reason : undefined;
  return resolve(
    typeof reason === "string" && Object.hasOwn(errorMessages, reason)
      ? errorMessages[reason as SecondBrainErrorReason]
      : errorMessages.unavailable,
  );
}

/**
 * The note as stored now when a save was refused because it changed after the edit began (in
 * another window, on another device, or by an agent); null for any other failure.
 */
export function secondBrainConflictNote(error: unknown): SecondBrainNote | null {
  if (typeof error !== "object" || error === null) return null;
  const { reason, current } = error as { reason?: unknown; current?: SecondBrainNote };
  return reason === "conflict" && current !== undefined ? current : null;
}

/** Unsaved edits to one note, kept while its editor is closed. */
export interface SecondBrainDraft {
  readonly title: string;
  readonly body: string;
  /** The stored version the edits started from, or null for a note not created yet. */
  readonly baseUpdatedAt: string | null;
}

/** Which note a draft belongs to. A note not created yet is told apart by its starting title. */
export function secondBrainDraftKey(input: {
  readonly environmentId: string;
  readonly projectId: string;
  readonly noteId: string | null;
  readonly title: string;
}): string {
  return JSON.stringify(
    input.noteId
      ? [input.environmentId, input.projectId, input.noteId]
      : [input.environmentId, input.projectId, null, input.title],
  );
}

/**
 * Unsaved note edits by draft key. A note editor closes when the person searches, switches
 * project or leaves the page; its edits wait here until they are saved or discarded, and the
 * editor restores them when the note opens again.
 */
function createSecondBrainDrafts() {
  const drafts = new Map<string, SecondBrainDraft>();
  return {
    get: (key: string): SecondBrainDraft | null => drafts.get(key) ?? null,
    set: (key: string, draft: SecondBrainDraft): void => {
      drafts.set(key, draft);
    },
    discard: (key: string): void => {
      drafts.delete(key);
    },
  };
}

/** The drafts of every note editor in this app. */
export const secondBrainDrafts = createSecondBrainDrafts();

/** Notes and chats whose links point at `nodeId`. */
export function secondBrainBacklinks(
  graph: SecondBrainGraph,
  nodeId: string,
): readonly SecondBrainGraphNode[] {
  const sources = new Set(
    graph.edges
      .filter((edge) => edge.target === nodeId && edge.kind !== "chat")
      .map((edge) => edge.source),
  );
  return graph.nodes.filter((node) => sources.has(node.id) && node.kind !== "project");
}

/** Where a note-to-note link resolves: the existing note, or a placeholder to create. */
export function secondBrainNoteNodeId(graph: SecondBrainGraph, title: string): string | null {
  const key = secondBrainKey(title);
  return (
    graph.nodes.find(
      (node) => node.kind === "note" && !node.missing && secondBrainKey(node.label) === key,
    )?.id ?? null
  );
}
