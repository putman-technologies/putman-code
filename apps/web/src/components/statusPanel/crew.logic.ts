import type { ThreadSubagentOverviewRow } from "@t3tools/client-runtime/state/thread-subagents";

/** Where a worker runs, as the crew card says it. */
export type CrewWhere =
  | { readonly kind: "remote"; readonly label: string }
  | { readonly kind: "worktree" }
  | { readonly kind: "here" };

export function crewWhere(
  row: Pick<ThreadSubagentOverviewRow, "subagent" | "childShell">,
  parentWorktreePath: string | null,
): CrewWhere {
  const remote = row.subagent?.remoteChild;
  if (remote !== undefined) return { kind: "remote", label: remote.label };
  const childPath = row.childShell?.worktreePath ?? null;
  return childPath !== null && childPath !== parentWorktreePath
    ? { kind: "worktree" }
    : { kind: "here" };
}

/**
 * The thread's own workers for the card: direct children only, already ordered with running ones
 * first. The rest stay a count that opens the full Subagents tab.
 */
export function crewWorkers(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
  limit: number,
): { readonly shown: ReadonlyArray<ThreadSubagentOverviewRow>; readonly hiddenCount: number } {
  const direct = rows.filter((row) => row.depth === 0);
  return { shown: direct.slice(0, limit), hiddenCount: Math.max(0, direct.length - limit) };
}
