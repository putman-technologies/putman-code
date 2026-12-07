import {
  WS_METHODS,
  type SecondBrainErrorReason,
  type SecondBrainGraph,
  type SecondBrainGraphNode,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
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
} satisfies Record<SecondBrainErrorReason, string>;

/** The sentence for a Second Brain failure; any other error reads as `unavailable`. */
export function secondBrainErrorMessage(
  error: unknown,
  resolve: MFunctionType = mFallback,
): string {
  const reason =
    typeof error === "object" && error !== null && "reason" in error ? error.reason : undefined;
  return resolve(
    typeof reason === "string" && Object.hasOwn(errorMessages, reason)
      ? errorMessages[reason as SecondBrainErrorReason]
      : errorMessages.unavailable,
  );
}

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
