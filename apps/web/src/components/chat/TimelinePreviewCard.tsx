import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, GlobeIcon, RotateCwIcon } from "lucide-react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { useThreadPreviewState } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { dispatchPreviewAction } from "../preview/previewActionBus";
import { Button } from "../ui/button";
import {
  matchPreviewSession,
  previewCardAddress,
  type TimelinePreviewCardInfo,
} from "./TimelinePreviewCard.logic";

/**
 * The page a run opened in the preview, under its last message: where it lives, whether it is
 * still open, and a way back to it. The preview has no screenshots, so the page's icon stands in.
 */
export function TimelinePreviewCard(props: {
  readonly card: TimelinePreviewCardInfo;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const openLink = useOpenLink(props.threadRef);
  const previewState = useThreadPreviewState(props.threadRef);
  const session = matchPreviewSession(props.card, Object.values(previewState.sessions));
  const overlay = session ? previewState.desktopByTabId[session.tabId] : undefined;
  const navStatus = overlay?.navStatus ?? session?.navStatus ?? null;
  const address = previewCardAddress(props.card, navStatus ? { navStatus } : null);
  const title = navStatus && navStatus._tag !== "Idle" ? navStatus.title.trim() : "";
  const favicon = overlay?.favicon?.dataUrl ?? null;
  // Refresh reaches the preview only while its tab is the one showing.
  const tabShowing = useRightPanelStore((state) => {
    const panel = selectThreadRightPanelState(state.byThreadKey, props.threadRef);
    return session !== null && panel.isOpen && panel.activeSurfaceId === `browser:${session.tabId}`;
  });
  const status =
    navStatus === null
      ? { tone: "closed" as const, label: gt`Preview closed` }
      : navStatus._tag === "Loading"
        ? { tone: "loading" as const, label: gt`Loading` }
        : navStatus._tag === "LoadFailed"
          ? { tone: "failed" as const, label: gt`Failed to load` }
          : { tone: "live" as const, label: props.card.refreshed ? gt`Refreshed` : gt`Live` };
  const canOpen = session !== null || props.card.target.kind === "url";
  const open = () => {
    if (session) {
      useRightPanelStore.getState().openBrowser(props.threadRef, session.tabId);
      return;
    }
    if (props.card.target.kind === "url") void openLink(props.card.target.url);
  };

  return (
    <div
      data-timeline-preview-card
      className="mt-3 max-w-xl overflow-hidden rounded-2xl border border-border bg-card"
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-border/70 py-1.5 ps-3 pe-1.5 text-xs text-muted-foreground">
        <span
          role="img"
          aria-label={status.label}
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            status.tone === "live"
              ? "bg-success"
              : status.tone === "loading"
                ? "bg-warning motion-safe:animate-pulse"
                : status.tone === "failed"
                  ? "bg-destructive"
                  : "bg-muted-foreground/40",
          )}
        />
        <span className="min-w-0 flex-1 truncate font-mono">{address}</span>
        {canOpen ? (
          <Button variant="ghost" size="compact" onClick={open}>
            {gt`Open preview`}
            <ArrowUpRightIcon aria-hidden />
          </Button>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-3 px-3 py-2.5">
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent"
        >
          {favicon ? (
            <img src={favicon} alt="" className="size-4" />
          ) : (
            <GlobeIcon className="size-4 text-muted-foreground" />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-foreground">
            {title || (props.card.target.kind === "port" ? gt`Dev server` : gt`Web page`)}
          </span>
          <span className="truncate text-xs text-muted-foreground">{status.label}</span>
        </span>
        {tabShowing ? (
          <Button
            variant="ghost-muted"
            size="compact"
            onClick={() => dispatchPreviewAction("refresh", ownerWindow)}
          >
            <RotateCwIcon aria-hidden />
            {gt`Refresh`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
