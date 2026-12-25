import type { EnvironmentId, PlaybookWorkflowId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";

import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { resolveThreadRouteTarget } from "~/threadRoutes";

/** The composer the person was in when they chose a workflow. */
export interface PlaybookComposerTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly target: ComposerThreadTarget;
  readonly threadId: ThreadId | null;
}

export interface PlaybookRunRequest {
  readonly environmentId: EnvironmentId;
  readonly workflowId: PlaybookWorkflowId;
  /** The project to suggest; the person confirms it in the dialog. */
  readonly projectId: ProjectId | null;
  readonly current: PlaybookComposerTarget | null;
}

export const playbookRunRequestAtom = Atom.make<PlaybookRunRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("playbook:run-request"),
);

/** Opens the run dialog, hosted once at the root so the palette and composer can open it. */
export function openPlaybookRun(request: PlaybookRunRequest): void {
  appAtomRegistry.set(playbookRunRequestAtom, request);
}

export function closePlaybookRun(): void {
  appAtomRegistry.set(playbookRunRequestAtom, null);
}

/** The thread or draft on screen, read when the person opens a run from the command palette. */
export function readRoutePlaybookComposerTarget(router: AnyRouter): PlaybookComposerTarget | null {
  const params = router.state.matches[router.state.matches.length - 1]?.params ?? {};
  const target = resolveThreadRouteTarget(params);
  if (target === null) return null;
  if (target.kind === "server") {
    const shell = readThreadShell(target.threadRef);
    if (shell === null) return null;
    return {
      environmentId: target.threadRef.environmentId,
      projectId: shell.projectId,
      target: target.threadRef,
      threadId: target.threadRef.threadId,
    };
  }
  const session = useComposerDraftStore.getState().getDraftSession(target.draftId);
  if (session === null) return null;
  return {
    environmentId: session.environmentId,
    projectId: session.projectId,
    target: target.draftId,
    threadId: session.threadId,
  };
}
