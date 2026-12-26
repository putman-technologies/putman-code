import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { playbookErrorMessage } from "@t3tools/client-runtime/state/playbook";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PlaybookExecutionFindings,
  PlaybookFinding,
  PlaybookHistoryScope,
  PlaybookWorkflow,
} from "@t3tools/contracts";
import { consolidatePlaybookFindings, countFindingsBySeverity } from "@t3tools/shared/playbook";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ArrowLeftIcon, ExternalLinkIcon, FileTextIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { ensureLocalApi } from "~/localApi";
import { useProjects } from "~/state/entities";
import { playbook } from "~/state/playbook";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { toastManager } from "../ui/toast";
import {
  PLAYBOOK_SEVERITIES,
  PlaybookAssessmentBadge,
  PlaybookExecutionBadge,
  PlaybookFindingsStateBadge,
  PlaybookSeverityBadge,
  usePlaybookSeverityLabel,
} from "./PlaybookBadges";
import { PlaybookIssueDialog } from "./PlaybookIssueDialog";
import {
  composePlaybookReportPrompt,
  groupExecutionsByPhase,
  playbookCoverage,
  projectRepositoryLabel,
} from "./playbook.logic";
import { usePlaybookComposerPlacement } from "./usePlaybookComposerPlacement";

export function PlaybookListSkeleton() {
  const gt = useGT();
  return (
    <div role="status" aria-label={gt`Loading`} className="grid gap-2 p-4">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-2/3" />
    </div>
  );
}

export function PlaybookQueryError({
  failure,
  onRetry,
}: {
  readonly failure: unknown;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 p-4 text-sm">
      <span>{playbookErrorMessage(failure, m)}</span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {gt`Retry`}
      </Button>
    </div>
  );
}

/** Assessments started here, newest first; administrators can switch to everyone's. */
export function PlaybookAssessmentList({
  environmentId,
  scope,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly scope: PlaybookHistoryScope;
  readonly onOpen: (assessmentId: string) => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const projects = useProjects();
  const query = useEnvironmentQuery(
    playbook.assessments({ environmentId, input: { scope, limit: 50 } }),
  );
  if (query.data === null) {
    return query.error !== null ? (
      <PlaybookQueryError failure={query.failure} onRetry={query.refresh} />
    ) : (
      <PlaybookListSkeleton />
    );
  }
  if (query.data.assessments.length === 0)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{gt`No assessments yet`}</EmptyTitle>
          <EmptyDescription>
            {gt`Start one from a suite's preview, or select several workflows in the library and choose Run as assessment.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <ul className="divide-y">
      {query.data.assessments.map((assessment) => {
        const project = projects.find(
          (candidate) =>
            candidate.environmentId === environmentId && candidate.id === assessment.projectId,
        );
        return (
          <li key={assessment.assessmentId}>
            <button
              type="button"
              className="grid w-full gap-1 px-4 py-3 text-start hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
              onClick={() => onOpen(assessment.assessmentId)}
            >
              <span className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{assessment.title}</span>
                <PlaybookAssessmentBadge status={assessment.status} />
              </span>
              <span className="text-xs text-muted-foreground">
                <T>
                  <Var>{project?.title ?? assessment.projectId}</Var> · started{" "}
                  <Var>{formatDateTimeTimestamp(assessment.createdAt, timestampFormat)}</Var> ·{" "}
                  <Var>{assessment.completed}</Var> of <Var>{assessment.total}</Var> done,{" "}
                  <Var>{assessment.failed}</Var> failed
                </T>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

type FindingWithReport = PlaybookFinding & { readonly report: PlaybookExecutionFindings };

/** One assessment: its phases and runs, the findings they reported, and what to do next. */
export function PlaybookAssessmentDetailView({
  environmentId,
  assessmentId,
  workflows,
  onBack,
}: {
  readonly environmentId: EnvironmentId;
  readonly assessmentId: string;
  readonly workflows: ReadonlyArray<PlaybookWorkflow>;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const severityLabel = usePlaybookSeverityLabel();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const handleNewThread = useNewThreadHandler();
  const placement = usePlaybookComposerPlacement();
  const cancelAssessment = useAtomCommand(playbook.cancelAssessment, { reportFailure: false });
  const continueAssessment = useAtomCommand(playbook.continueAssessment, {
    reportFailure: false,
  });
  const projects = useProjects();
  const query = useEnvironmentQuery(
    playbook.assessment({ environmentId, input: { assessmentId } }),
  );
  const [issueFor, setIssueFor] = useState<FindingWithReport | null>(null);
  const [acting, setActing] = useState(false);

  const back = (
    <Button variant="ghost" size="xs" onClick={onBack}>
      <ArrowLeftIcon aria-hidden />
      {gt`All assessments`}
    </Button>
  );
  if (query.data === null) {
    return (
      <div className="grid gap-2 p-4">
        <div>{back}</div>
        {query.error !== null ? (
          <PlaybookQueryError failure={query.failure} onRetry={query.refresh} />
        ) : (
          <PlaybookListSkeleton />
        )}
      </div>
    );
  }
  const { assessment } = query.data;
  const project =
    projects.find(
      (candidate) =>
        candidate.environmentId === environmentId && candidate.id === assessment.projectId,
    ) ?? null;
  const suite = workflows.find((workflow) => workflow.id === assessment.suiteId) ?? null;
  const groups = groupExecutionsByPhase(query.data.executions, suite?.suite?.phases ?? null);
  const coverage = playbookCoverage(query.data);
  const coverageById = new Map(coverage.map((row) => [row.executionId, row]));
  const findings = consolidatePlaybookFindings(query.data.reports);
  const counts = countFindingsBySeverity(findings);

  const act = async (kind: "cancel" | "continue") => {
    if (kind === "cancel") {
      const confirmed = await ensureLocalApi().dialogs.confirm(
        [
          gt`Cancel this assessment?`,
          gt`Queued workflows won't start. Threads already running keep running until you stop them.`,
        ].join("\n"),
        { variant: "destructive" },
      );
      if (!confirmed) return;
    }
    setActing(true);
    const command = kind === "cancel" ? cancelAssessment : continueAssessment;
    const result = await command({ environmentId, input: { assessmentId } });
    setActing(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      toastManager.add({
        type: "error",
        title: kind === "cancel" ? gt`Couldn't cancel the assessment` : gt`Couldn't continue`,
        description: playbookErrorMessage(squashAtomCommandFailure(result), m),
      });
  };

  const writeReport = async () => {
    if (project === null) return;
    const { text, omitted } = composePlaybookReportPrompt({
      title: assessment.title,
      repository: projectRepositoryLabel(project.repositoryIdentity),
      commit: assessment.commit,
      synthesis: suite?.suite?.synthesis ?? null,
      coverage,
      findings,
    });
    const created = await handleNewThread(scopeProjectRef(project.environmentId, project.id));
    if (created === null) {
      toastManager.add({ type: "error", title: gt`Couldn't open a new thread in this project.` });
      return;
    }
    if (!(await placement.place(created.draftId, text))) return;
    toastManager.add({
      type: "info",
      title: gt`Report prompt added`,
      description:
        omitted > 0
          ? gt`${plural(
              { count: omitted },
              {
                one: part`${{ count: omitted }} lower-severity finding was left out to keep it small. Read it, choose a model, then send it.`,
                other: part`${{ count: omitted }} lower-severity findings were left out to keep it small. Read it, choose a model, then send it.`,
              },
            )}`
          : gt`Read it, choose a model in the composer, then send it.`,
    });
  };

  return (
    <div className="grid gap-5 p-4">
      <div>{back}</div>
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">{assessment.title}</h2>
          <PlaybookAssessmentBadge status={assessment.status} />
        </div>
        <p className="text-xs text-muted-foreground">
          <T>
            <Var>{project?.title ?? assessment.projectId}</Var> · revision{" "}
            <Var>{assessment.commit.slice(0, 12)}</Var> · started{" "}
            <Var>{formatDateTimeTimestamp(assessment.createdAt, timestampFormat)}</Var>
          </T>
        </p>
        <p className="text-sm">
          <T>
            <Var>{assessment.completed}</Var> completed, <Var>{assessment.running}</Var> running,{" "}
            <Var>{assessment.queued}</Var> queued, <Var>{assessment.failed}</Var> failed,{" "}
            <Var>{assessment.cancelled}</Var> cancelled of <Var>{assessment.total}</Var>
          </T>
        </p>
        {assessment.deadlineAt !== null && assessment.status === "running" ? (
          <p className="text-xs text-muted-foreground">
            <T>
              Stops starting threads at{" "}
              <Var>{formatDateTimeTimestamp(assessment.deadlineAt, timestampFormat)}</Var>
            </T>
          </p>
        ) : null}
        {assessment.status === "blocked" ? (
          <p role="alert" className="text-sm text-warning-foreground">
            {gt`A workflow failed in a phase later phases depend on. Continue to run the next phases anyway, or cancel.`}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {assessment.status === "blocked" ? (
            <Button size="sm" disabled={acting} onClick={() => void act("continue")}>
              {gt({ context: "button, resume a blocked assessment" })`Continue`}
            </Button>
          ) : null}
          {assessment.status === "running" || assessment.status === "blocked" ? (
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={acting}
              onClick={() => void act("cancel")}
            >
              {gt`Cancel assessment`}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={project === null}
            onClick={() => void writeReport()}
          >
            <FileTextIcon aria-hidden />
            {gt`Write consolidated report`}
          </Button>
        </div>
      </header>

      <section className="grid gap-3">
        <h3 className="text-sm font-medium">{gt`Runs`}</h3>
        {groups.map((group) => (
          <div key={group.id ?? "other"} className="grid gap-1">
            {group.title !== null ? (
              <h4 className="text-xs font-medium text-muted-foreground">{group.title}</h4>
            ) : null}
            <ul className="divide-y rounded-md border">
              {group.executions.length === 0 ? (
                <li className="px-3 py-2 text-xs text-muted-foreground">
                  {gt`Nothing in this phase has started yet.`}
                </li>
              ) : null}
              {group.executions.map((execution) => {
                const row = coverageById.get(execution.executionId);
                return (
                  <li
                    key={execution.executionId}
                    className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
                  >
                    <span className="text-xs text-muted-foreground">{execution.workflowId}</span>
                    <span className="min-w-0 flex-1 truncate">{execution.workflowTitle}</span>
                    <PlaybookExecutionBadge status={execution.status} />
                    {row?.findingsState ? (
                      <PlaybookFindingsStateBadge state={row.findingsState} />
                    ) : null}
                    {execution.threadId !== null ? (
                      <Link
                        to="/$environmentId/$threadId"
                        params={buildThreadRouteParams(
                          scopeThreadRef(environmentId, execution.threadId),
                        )}
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:underline"
                      >
                        <ExternalLinkIcon aria-hidden className="size-3" />
                        {gt`Open thread`}
                      </Link>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>

      <section className="grid gap-2">
        <h3 className="text-sm font-medium">{gt`Coverage`}</h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{gt`Workflow`}</TableHead>
              <TableHead>{gt`Run`}</TableHead>
              <TableHead>{gt`Findings`}</TableHead>
              {PLAYBOOK_SEVERITIES.map((severity) => (
                <TableHead key={severity} className="text-end">
                  {severityLabel(severity)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {coverage.map((row) => (
              <TableRow key={row.executionId}>
                <TableCell>
                  <span className="text-xs text-muted-foreground">{row.workflowId}</span>{" "}
                  {row.workflowTitle}
                </TableCell>
                <TableCell>
                  <PlaybookExecutionBadge status={row.status} />
                </TableCell>
                <TableCell>
                  {row.findingsState === null ? (
                    <span className="text-xs text-muted-foreground">{gt`Not read yet`}</span>
                  ) : (
                    <div className="grid gap-0.5">
                      <PlaybookFindingsStateBadge state={row.findingsState} />
                      {row.problem !== null ? (
                        <span className="text-xs text-muted-foreground">{row.problem}</span>
                      ) : null}
                    </div>
                  )}
                </TableCell>
                {PLAYBOOK_SEVERITIES.map((severity) => (
                  <TableCell key={severity} className="text-end">
                    {row.counts[severity]}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      <section className="grid gap-2">
        <h3 className="text-sm font-medium">
          <T>
            Findings (<Var>{findings.length}</Var>)
          </T>
        </h3>
        <p className="flex flex-wrap gap-1.5">
          {PLAYBOOK_SEVERITIES.map((severity) => (
            <span key={severity} className="inline-flex items-center gap-1 text-xs">
              <PlaybookSeverityBadge severity={severity} />
              <span className="tabular-nums">{counts[severity]}</span>
            </span>
          ))}
        </p>
        <p className="text-xs text-muted-foreground">
          {gt`Findings come from agent replies. They are advisory and need human review; they are not a compliance certification.`}
        </p>
        {findings.length === 0 ? (
          <p className="text-sm text-muted-foreground">{gt`No findings reported yet.`}</p>
        ) : (
          <ul className="grid gap-2">
            {findings.map((finding) => (
              <li key={finding.key} className="rounded-md border">
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <PlaybookSeverityBadge severity={finding.severity} />
                    <span className="min-w-0 flex-1 font-medium">{finding.title}</span>
                    <span className="text-xs text-muted-foreground">
                      {finding.report.workflowId}
                    </span>
                  </summary>
                  <div className="grid gap-2 border-t px-3 py-2 text-sm">
                    <FindingField label={gt`Confidence`} text={finding.confidence} />
                    <FindingField label={gt`Evidence`} text={finding.evidence} />
                    <FindingField label={gt`Impact`} text={finding.impact} />
                    <FindingField label={gt`Recommendation`} text={finding.recommendation} />
                    <FindingField label={gt`Acceptance test`} text={finding.acceptanceTest} />
                    <div>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={project === null}
                        onClick={() => setIssueFor(finding)}
                      >
                        {gt`Create GitHub issue`}
                      </Button>
                    </div>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>
      {issueFor !== null && project !== null ? (
        <PlaybookIssueDialog
          project={project}
          finding={issueFor}
          report={issueFor.report}
          onClose={() => setIssueFor(null)}
        />
      ) : null}
      {placement.dialog}
    </div>
  );
}

/** A finding's field as plain text: replies are untrusted, so nothing is rendered as markup. */
function FindingField({ label, text }: { readonly label: string; readonly text: string }) {
  if (text.length === 0) return null;
  return (
    <div className="grid gap-0.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
    </div>
  );
}
