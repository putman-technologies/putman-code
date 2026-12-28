import { useGT } from "gt-react";

import { isMacPlatform } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { QuickReplyChip } from "./quickReplyChips.logic";

/**
 * Follow-ups for the latest run, over the composer. A click puts the reply in the composer to
 * edit; ⌘-click (Ctrl-click elsewhere) sends it as it is.
 */
export function QuickReplyChips(props: {
  readonly chips: ReadonlyArray<QuickReplyChip>;
  readonly onFill: (prompt: string) => void;
  readonly onSend: (prompt: string) => void;
}) {
  const gt = useGT();
  const mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  const sendHint = mac ? gt`Click to edit, ⌘-click to send` : gt`Click to edit, Ctrl-click to send`;
  if (props.chips.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={gt`Suggested replies`}
      data-quick-reply-chips
      className="flex min-w-0 flex-wrap gap-2 px-1 pb-2"
    >
      {props.chips.map((chip) => (
        <SharedTooltipTrigger
          key={chip.id}
          label={chip.label === chip.prompt ? sendHint : `${chip.prompt} · ${sendHint}`}
          render={
            <button
              type="button"
              className="max-w-full cursor-pointer truncate rounded-full border border-border bg-background px-3 py-1.25 text-xs text-muted-foreground outline-none hover:border-primary hover:text-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-safe:transition-colors"
              onClick={(event) => {
                if (mac ? event.metaKey : event.ctrlKey) props.onSend(chip.prompt);
                else props.onFill(chip.prompt);
              }}
            />
          }
        >
          {chip.label}
        </SharedTooltipTrigger>
      ))}
    </div>
  );
}
