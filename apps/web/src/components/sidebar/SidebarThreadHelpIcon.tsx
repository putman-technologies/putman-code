import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { HandIcon } from "lucide-react";

import { useThreadHelpOpen } from "../../state/help";

/** Marks a member's thread whose request for the owner's help is still open. */
export function SidebarThreadHelpIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const open = useThreadHelpOpen(props.environmentId, props.threadId);
  if (!open) return null;
  return (
    <HandIcon
      role="img"
      aria-label={gt`Help requested`}
      data-testid={`sidebar-help-${props.threadId}`}
      className="size-3 shrink-0 text-warning-foreground"
    />
  );
}
