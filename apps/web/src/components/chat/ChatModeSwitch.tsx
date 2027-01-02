import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CodeXmlIcon, MessageCircleIcon } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSidebar } from "../ui/sidebar";

import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { readProject, readThreadShell, useProjects } from "~/state/entities";
import { useEnvironmentPeople } from "~/state/people";
import { useEnvironmentScope } from "~/state/session";
import { buildThreadRouteParams, type ThreadRouteTarget } from "~/threadRoutes";
import { cn } from "~/lib/utils";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

const ModeSlot = createContext<HTMLDivElement | null>(null);
const SetModeSlot = createContext<((element: HTMLDivElement | null) => void) | null>(null);

export function MacModePlacement({ children }: { children: ReactNode }) {
  const { isMobile, open } = useSidebar();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return (
    <SetModeSlot value={setSlot}>
      <ModeSlot value={open && !isMobile ? slot : null}>{children}</ModeSlot>
    </SetModeSlot>
  );
}

export function MacModeSlot() {
  const ref = useContext(SetModeSlot);
  return ref ? <div ref={ref} className="@container/mode-slot ml-1 min-w-0 flex-1" /> : null;
}

// Routes remount the header. Keep each window's return destination separate.
const returnTargets = new WeakMap<AnyRouter, ThreadRouteTarget>();

function canResume(target: ThreadRouteTarget, chat: boolean) {
  const thread =
    target.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : readThreadShell(target.threadRef);
  if (!thread || ("archivedAt" in thread && thread.archivedAt)) return false;
  const project = readProject(scopeProjectRef(thread.environmentId, thread.projectId));
  return project && !project.archivedAt && Boolean(project.isScratch) === chat;
}

export function ChatModeSwitch({
  project,
  centered = false,
}: {
  project: EnvironmentProject | null;
  centered?: boolean;
}) {
  const gt = useGT();
  const slot = useContext(ModeSlot);
  const router = useRouter();
  const target = useThreadRouteTarget();
  const projects = useProjects();
  const newThread = useNewThreadHandler();
  const scratch = useScratchProject();
  const chat = project?.isScratch === true;
  const environmentId = scratch.scratchEnvironmentId(project?.environmentId ?? null);
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // The server opens Chat's folder for its owner only.
  const isTeammate = useEnvironmentPeople(environmentId)?.selfPersonId !== undefined;
  const [pending, setPending] = useState(false);
  if (!chat && (!environmentId || !canStart || isTeammate)) return null;

  async function switchMode() {
    const previous = returnTargets.get(router);
    if (target) returnTargets.set(router, target);
    if (previous && canResume(previous, !chat)) {
      return previous.kind === "draft"
        ? router.navigate({ to: "/draft/$draftId", params: { draftId: previous.draftId } })
        : router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(previous.threadRef),
          });
    }
    const location = router.state.location;
    const destination = chat
      ? (projects.find(
          (p) => !p.archivedAt && !p.isScratch && p.environmentId === project?.environmentId,
        ) ?? projects.find((p) => !p.archivedAt && !p.isScratch))
      : environmentId && (await scratch.openScratchProject(environmentId));
    if (router.state.location !== location) return;
    if (!destination) {
      if (chat) openCommandPalette({ open: "add-project" });
      return;
    }
    const ref = scopeProjectRef(destination.environmentId, destination.id);
    const draft = useComposerDraftStore.getState().getDraftSessionByProjectRef(ref);
    if (draft) await router.navigate({ to: "/draft/$draftId", params: { draftId: draft.draftId } });
    else await newThread(ref);
  }

  const control = (
    <div
      data-centered={centered || undefined}
      className={cn(
        "shrink-0 [-webkit-app-region:no-drag]",
        centered &&
          !slot &&
          "peer/mode @2xl/chat-header:absolute @2xl/chat-header:left-1/2 @2xl/chat-header:-translate-x-1/2",
      )}
    >
      <ToggleGroup
        size={slot ? "xs" : "segmented"}
        value={[chat ? "chat" : "code"]}
        disabled={pending}
        onValueChange={(values) => {
          if (!values.length) return;
          setPending(true);
          void switchMode().finally(() => setPending(false));
        }}
      >
        <ToggleGroupItem value="chat" aria-label={gt`Chat`}>
          <MessageCircleIcon />
          <span
            className={slot ? "@max-[11rem]/mode-slot:sr-only" : "@max-lg/chat-header:sr-only"}
          >{gt`Chat`}</span>
        </ToggleGroupItem>
        <ToggleGroupItem value="code" aria-label={gt`Code`}>
          <CodeXmlIcon />
          <span
            className={slot ? "@max-[11rem]/mode-slot:sr-only" : "@max-lg/chat-header:sr-only"}
          >{gt`Code`}</span>
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
  return slot ? createPortal(control, slot) : control;
}
