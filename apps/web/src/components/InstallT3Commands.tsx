import { T } from "gt-react";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

/**
 * Setup steps for another computer: run `command` with the `t3` command, which comes with the
 * desktop app. Stoke has no standalone installer script.
 */
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <CommandBlock command={command} />
      <p className="text-xs text-muted-foreground">
        <T>
          This needs the <code className="font-mono">t3</code> command, which comes with the Stoke
          desktop app.
        </T>
      </p>
    </div>
  );
}
