import { playbookErrorMessage } from "@t3tools/client-runtime/state/playbook";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PlaybookAccess,
  PlaybookWorkflow,
  PlaybookWorkflowDetail,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckCircle2Icon, CircleAlertIcon, PlayIcon, StarIcon, UsersIcon } from "lucide-react";

import { playbook } from "~/state/playbook";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { PlaybookKindBadge, PlaybookModeBadge, PlaybookStatusBadge } from "./PlaybookBadges";
import { PlaybookQueryError } from "./PlaybookAssessments";
import { type PlaybookProposalAction, PlaybookProposeMenu } from "./PlaybookProposeDialog";
import { usePlaybookRunBlocker } from "./PlaybookRunDialog";
import { playbookSuiteApproval } from "./playbook.logic";

/**
 * One workflow: its metadata, the whole file as plain text (never rendered as Markdown or HTML),
 * and for a suite its phases and whether every member is approved.
 */
export function PlaybookPreview({
  environmentId,
  workflow,
  workflows,
  access,
  favorite,
  onRun,
  onRunAssessment,
  onPropose,
}: {
  readonly environmentId: EnvironmentId;
  readonly workflow: PlaybookWorkflow;
  readonly workflows: ReadonlyArray<PlaybookWorkflow>;
  readonly access: PlaybookAccess;
  readonly favorite: boolean;
  readonly onRun: () => void;
  readonly onRunAssessment: () => void;
  readonly onPropose: (
    action: PlaybookProposalAction,
    detail: PlaybookWorkflowDetail | null,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const runBlocker = usePlaybookRunBlocker();
  const setFavorite = useAtomCommand(playbook.setFavorite, { reportFailure: false });
  const query = useEnvironmentQuery(
    playbook.workflow({ environmentId, input: { workflowId: workflow.id } }),
  );
  const blocker = runBlocker(workflow, access);
  const approval = workflow.kind === "suite" ? playbookSuiteApproval(workflow, workflows) : null;
  const memberBlocked =
    approval !== null &&
    approval.members.some(
      (member) => member.workflow === null || runBlocker(member.workflow, access) !== null,
    );

  const toggleFavorite = async () => {
    const result = await setFavorite({
      environmentId,
      input: { workflowId: workflow.id, favorite: !favorite },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      toastManager.add({
        type: "error",
        title: gt`Couldn't update favorites`,
        description: playbookErrorMessage(squashAtomCommandFailure(result), m),
      });
  };

  return (
    <article className="grid min-w-0 gap-4 p-4">
      <header className="grid gap-2">
        <div className="flex flex-wrap items-start gap-2">
          <h2 className="min-w-0 flex-1 text-base font-semibold">{workflow.title}</h2>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-pressed={favorite}
            aria-label={favorite ? gt`Remove from favorites` : gt`Add to favorites`}
            onClick={() => void toggleFavorite()}
          >
            <StarIcon aria-hidden className={favorite ? "fill-current" : undefined} />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">
            {workflow.id} · v{workflow.version}
          </span>
          <PlaybookStatusBadge status={workflow.status} />
          <PlaybookKindBadge kind={workflow.kind} />
          <PlaybookModeBadge mode={workflow.mode} />
        </div>
        {workflow.description ? (
          <p className="text-sm text-muted-foreground">{workflow.description}</p>
        ) : null}
        {workflow.replacedBy !== null ? (
          <p className="text-sm text-warning-foreground">
            <T>
              Replaced by <Var>{workflow.replacedBy}</Var>.
            </T>
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={blocker !== null} onClick={onRun}>
            <PlayIcon aria-hidden />
            {workflow.kind === "suite" ? gt`Run coordinator prompt` : gt`Run`}
          </Button>
          {workflow.kind === "suite" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={blocker !== null || memberBlocked}
              onClick={onRunAssessment}
            >
              <UsersIcon aria-hidden />
              {gt`Run coordinated assessment`}
            </Button>
          ) : null}
          {access.canPropose ? (
            <PlaybookProposeMenu
              workflow={workflow}
              onChoose={(action) => onPropose(action, query.data)}
            />
          ) : null}
        </div>
        {blocker !== null ? (
          <p className="text-xs text-muted-foreground">{blocker}</p>
        ) : workflow.status !== "approved" ? (
          <p className="text-xs text-warning-foreground">
            {gt`Still in review: you'll be asked to acknowledge that before it runs.`}
          </p>
        ) : null}
      </header>

      {approval !== null && workflow.suite !== null ? (
        <section className="grid gap-2">
          <p
            className={
              approval.approved
                ? "flex items-center gap-1.5 text-sm text-success-foreground"
                : "flex items-center gap-1.5 text-sm text-warning-foreground"
            }
          >
            {approval.approved ? (
              <CheckCircle2Icon aria-hidden className="size-4" />
            ) : (
              <CircleAlertIcon aria-hidden className="size-4" />
            )}
            {approval.approved
              ? gt`Approved: the suite and every workflow in it are approved.`
              : gt`Not approved: a suite counts as approved only when it and every workflow in it are approved.`}
          </p>
          <ol className="grid gap-2">
            {workflow.suite.phases.map((phase, index) => (
              <li key={phase.id} className="grid gap-1 rounded-md border p-2.5">
                <span className="text-sm font-medium">
                  <T>
                    Phase <Var>{index + 1}</Var>: <Var>{phase.title}</Var>
                  </T>
                </span>
                {phase.dependsOn.length > 0 ? (
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Waits for: <Var>{phase.dependsOn.join(", ")}</Var>
                    </T>
                  </span>
                ) : null}
                <ul className="grid gap-1">
                  {phase.workflowIds.map((id) => {
                    const member = workflows.find((candidate) => candidate.id === id);
                    return (
                      <li key={id} className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-xs text-muted-foreground">{id}</span>
                        <span className="min-w-0 truncate">{member?.title ?? id}</span>
                        {member ? (
                          <PlaybookStatusBadge status={member.status} />
                        ) : (
                          <span className="text-xs text-warning-foreground">
                            {gt`Not in the catalog`}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section className="grid gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">{gt`Workflow file`}</h3>
        {query.data !== null ? (
          <pre className="max-h-[60vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
            {query.data.markdown}
          </pre>
        ) : query.error !== null ? (
          <PlaybookQueryError failure={query.failure} onRetry={query.refresh} />
        ) : (
          <div role="status" aria-label={gt`Loading the workflow file`} className="grid gap-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        )}
      </section>
    </article>
  );
}
