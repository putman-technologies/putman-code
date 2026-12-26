import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, PlaybookExecution, PlaybookHistoryScope } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useProjects } from "~/state/entities";
import { playbook } from "~/state/playbook";
import { useEnvironmentQuery } from "~/state/query";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import {
  PlaybookExecutionBadge,
  PlaybookFindingsStateBadge,
  PlaybookSeverityBadge,
} from "./PlaybookBadges";
import { PlaybookListSkeleton, PlaybookQueryError } from "./PlaybookAssessments";

const PAGE_SIZE = 50;

/** Playbook runs, newest first, a page at a time. */
export function PlaybookHistory({
  environmentId,
  scope,
}: {
  readonly environmentId: EnvironmentId;
  readonly scope: PlaybookHistoryScope;
}) {
  // Each later page starts before the last row of the page above it.
  const [cursors, setCursors] = useState<ReadonlyArray<string>>([]);
  return (
    <div className="grid">
      <HistoryPage
        environmentId={environmentId}
        scope={scope}
        before={null}
        last={cursors.length === 0}
        onMore={(cursor) => setCursors([cursor])}
      />
      {cursors.map((cursor, index) => (
        <HistoryPage
          key={cursor}
          environmentId={environmentId}
          scope={scope}
          before={cursor}
          last={index === cursors.length - 1}
          onMore={(next) => setCursors([...cursors.slice(0, index + 1), next])}
        />
      ))}
    </div>
  );
}

function HistoryPage({
  environmentId,
  scope,
  before,
  last,
  onMore,
}: {
  readonly environmentId: EnvironmentId;
  readonly scope: PlaybookHistoryScope;
  readonly before: string | null;
  readonly last: boolean;
  readonly onMore: (cursor: string) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    playbook.history({
      environmentId,
      input: { scope, limit: PAGE_SIZE, ...(before === null ? {} : { before }) },
    }),
  );
  if (query.data === null) {
    return query.error !== null ? (
      <PlaybookQueryError failure={query.failure} onRetry={query.refresh} />
    ) : (
      <PlaybookListSkeleton />
    );
  }
  const { executions, hasMore } = query.data;
  if (executions.length === 0 && before === null)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{gt`No runs yet`}</EmptyTitle>
          <EmptyDescription>
            {gt`Workflows you put in a composer or run in an assessment show here.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  const lastRow = executions.at(-1);
  return (
    <>
      <ul className="divide-y">
        {executions.map((execution) => (
          <HistoryRow
            key={execution.executionId}
            environmentId={environmentId}
            execution={execution}
          />
        ))}
      </ul>
      {last && hasMore && lastRow ? (
        <div className="p-3">
          <Button variant="outline" size="sm" onClick={() => onMore(lastRow.createdAt)}>
            {gt`Show older runs`}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function HistoryRow({
  environmentId,
  execution,
}: {
  readonly environmentId: EnvironmentId;
  readonly execution: PlaybookExecution;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const projects = useProjects();
  const [reviewing, setReviewing] = useState(false);
  const project = projects.find(
    (candidate) =>
      candidate.environmentId === environmentId && candidate.id === execution.projectId,
  );
  return (
    <li className="grid gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs text-muted-foreground">{execution.workflowId}</span>
        <span className="min-w-0 flex-1 truncate font-medium">{execution.workflowTitle}</span>
        <span className="text-xs text-muted-foreground">v{execution.workflowVersion}</span>
        <PlaybookExecutionBadge status={execution.status} />
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span>
          <T>
            <Var>{project?.title ?? execution.projectId}</Var> ·{" "}
            <Var>{formatDateTimeTimestamp(execution.createdAt, timestampFormat)}</Var> · revision{" "}
            <Var>{execution.commit.slice(0, 12)}</Var>
          </T>
        </span>
        {execution.mine ? null : <span>{gt`Someone else's run`}</span>}
        {execution.threadId !== null ? (
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(scopeThreadRef(environmentId, execution.threadId))}
            className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
          >
            <ExternalLinkIcon aria-hidden className="size-3" />
            {gt`Open thread`}
          </Link>
        ) : null}
        {execution.status !== "inserted" ? (
          <Button size="xs" variant="ghost" onClick={() => setReviewing(!reviewing)}>
            {reviewing ? gt`Hide findings` : gt`Review findings`}
          </Button>
        ) : null}
      </div>
      {reviewing ? (
        <ExecutionFindings environmentId={environmentId} executionId={execution.executionId} />
      ) : null}
    </li>
  );
}

function ExecutionFindings({
  environmentId,
  executionId,
}: {
  readonly environmentId: EnvironmentId;
  readonly executionId: string;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(playbook.findings({ environmentId, input: { executionId } }));
  if (query.data === null) {
    return query.error !== null ? (
      <PlaybookQueryError failure={query.failure} onRetry={query.refresh} />
    ) : (
      <PlaybookListSkeleton />
    );
  }
  const report = query.data;
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <PlaybookFindingsStateBadge state={report.state} />
        {report.problem !== null ? (
          <span className="text-xs text-muted-foreground">{report.problem}</span>
        ) : null}
      </div>
      {report.state === "parsed" && report.findings.length === 0 ? (
        <p className="text-sm text-muted-foreground">{gt`The run confirmed no findings.`}</p>
      ) : null}
      <ul className="grid gap-1">
        {report.findings.map((finding) => (
          <li key={finding.key} className="flex flex-wrap items-start gap-2 text-sm">
            <PlaybookSeverityBadge severity={finding.severity} />
            <span className="min-w-0 flex-1">
              <span className="font-medium">{finding.title}</span>
              {finding.recommendation ? (
                <span className="block whitespace-pre-wrap text-xs text-muted-foreground wrap-anywhere">
                  {finding.recommendation}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
