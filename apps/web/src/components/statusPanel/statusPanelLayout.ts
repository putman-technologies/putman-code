/** Windows narrower than this leave the chat the whole width. */
export const STATUS_PANEL_NARROW_MEDIA_QUERY = "(max-width: 1099px)";

export type StatusPanelHiddenReason = "collapsed" | "narrow" | "workspace-panel";

export interface StatusPanelPresence {
  readonly visible: boolean;
  /** Why the panel is hidden, so the toggle can say what showing it takes. */
  readonly hiddenReason: StatusPanelHiddenReason | null;
}

/**
 * The status panel and the workspace panel (diff, preview, files, terminals) share the right
 * edge. The workspace panel wins while open; the status panel comes back when it closes, and the
 * user's own choice to hide it is remembered apart from that.
 */
export function resolveStatusPanelPresence(input: {
  readonly collapsed: boolean;
  readonly narrow: boolean;
  readonly workspacePanelOpen: boolean;
}): StatusPanelPresence {
  if (input.narrow) return { visible: false, hiddenReason: "narrow" };
  if (input.workspacePanelOpen) return { visible: false, hiddenReason: "workspace-panel" };
  if (input.collapsed) return { visible: false, hiddenReason: "collapsed" };
  return { visible: true, hiddenReason: null };
}

/** What the status toggle does: hide the panel, show it, or swap the workspace panel for it. */
export function statusPanelToggleAction(
  presence: StatusPanelPresence,
): "collapse" | "expand" | "close-workspace-panel" | "none" {
  if (presence.visible) return "collapse";
  switch (presence.hiddenReason) {
    case "collapsed":
      return "expand";
    case "workspace-panel":
      return "close-workspace-panel";
    default:
      return "none";
  }
}
