import { T } from "gt-react";
import { LINUX_SERVER_INSTALL_URL } from "~/branding";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

/**
 * Setup steps for another computer: run `command`. The desktop app installs the CLI as
 * `putmancode`; a Linux server installs `t3` from its release archive.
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
          On a computer with the Stoke desktop app, type{" "}
          <code className="font-mono">putmancode</code> in place of{" "}
          <code className="font-mono">t3</code>. On a Linux server, install{" "}
          <code className="font-mono">t3</code> first.
        </T>
      </p>
      <a
        className="inline-block text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
        href={LINUX_SERVER_INSTALL_URL}
        target="_blank"
        rel="noreferrer noopener"
      >
        <T>Linux server install steps</T>
      </a>
    </div>
  );
}
