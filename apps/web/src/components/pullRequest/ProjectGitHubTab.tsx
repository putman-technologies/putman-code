import { useAtomValue } from "@effect/atom-react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  httpsWebUrl,
  type EnvironmentId,
  type ProjectGitHubStatus,
  type ProjectId,
  type PullRequestListEntry,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PullRequestGlyph } from "./pullRequestIcons";
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { projectGitHubStatusQuery } from "../../state/projects";
import { pullRequestEnvironment } from "../../state/pullRequests";
import { useEnvironmentQuery } from "../../state/query";
import { isElectron } from "../../env";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { guideRunKey, useGuideRunStore } from "./guide/guideRunStore";

type Scope = { projectId: ProjectId; environmentId: EnvironmentId };
type Pull = Pick<PullRequestListEntry, "host" | "repository" | "number" | "url">;
type Review = (pull: Pull, code: boolean) => void;
function summary(body: string) {
  return body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .split(/\n\s*\n/)
    .map((p) =>
      p
        .split("\n")
        .filter((l) => !/^\s*(?:#{1,6}\s|\|)/.test(l))
        .map((l) => l.replace(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?/, ""))
        .join(" ")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*|`/g, "")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, 2)
    .join(" ")
    .slice(0, 700);
}
function ChangeSummary({
  scope,
  pull,
  review,
}: {
  scope: Scope;
  pull: PullRequestListEntry;
  review: Review;
}) {
  const gt = useGT();
  const detail = useEnvironmentQuery(
    pullRequestEnvironment.detail({
      environmentId: scope.environmentId,
      input: {
        projectId: scope.projectId,
        host: pull.host,
        repository: pull.repository,
        number: pull.number,
        allowStale: false,
      },
    }),
  );
  const prose = summary(detail.data?.body ?? "");
  return (
    <div className="space-y-3">
      <p className="whitespace-pre-line break-words text-sm">{prose || pull.title}</p>
      <p className="break-all font-mono text-xs text-muted-foreground">
        {pull.headBranch} → {pull.baseBranch}
      </p>
      <Button size="sm" onClick={() => review(pull, true)}>
        {gt("Review changes")}
      </Button>
    </div>
  );
}
function ProjectChanges({ scope, status }: { scope: Scope; status: ProjectGitHubStatus }) {
  const gt = useGT(),
    navigate = useNavigate();
  const [selected, setSelected] = useState("");
  const open = status.open ?? [];
  const pulls = [...open].sort(
    (a, b) =>
      Number(b.checksState === "failing") - Number(a.checksState === "failing") ||
      Number(b.viewerReviewRequested) - Number(a.viewerReviewRequested),
  );
  const chosen = pulls.find((p) => p.url === selected) ?? pulls[0];
  const review: Review = (p, code) => {
    const ref = {
      projectId: scope.projectId,
      host: p.host,
      repository: p.repository,
      number: p.number,
    };
    useGuideRunStore
      .getState()
      .showPageDetailTab(guideRunKey(scope.environmentId, ref), code ? "code" : "summary");
    void navigate({
      to: "/pull-requests",
      search: {
        ...scope,
        ...ref,
        selectedEnvironmentId: scope.environmentId,
        selectedProjectId: scope.projectId,
        selectedHost: p.host,
        selectedUrl: p.url,
        involvement: "all",
        state: "all",
      },
    });
  };
  const prod = status.production?.find((d) => d.state === "SUCCESS");
  const last = status.production?.[0];
  const range = status.unshipped;
  const merges = new Map<number, string>();
  for (const c of range ?? []) for (const pr of c.pulls) merges.set(pr, c.title);
  const blocked = pulls.filter(
    (p) =>
      !p.isDraft ||
      p.checksState === "failing" ||
      p.mergeability === "conflicting" ||
      p.viewerReviewRequested,
  );
  return (
    <div className="space-y-7">
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{gt("Needs your attention")}</h2>
        {status.open === null ? (
          <p role="status">{gt("Pull requests unavailable")}</p>
        ) : blocked.length === 0 ? (
          <p className="text-muted-foreground">{gt("Nothing needs your attention.")}</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {blocked.map((p) => {
              const failing = p.checksState === "failing";
              const reason = failing
                ? gt("CI failed")
                : p.mergeability === "conflicting"
                  ? gt("Resolve merge conflicts")
                  : p.reviewDecision === "changes-requested"
                    ? gt("Changes requested")
                    : p.viewerReviewRequested
                      ? gt("Ready for your review")
                      : p.reviewDecision === "review-required"
                        ? gt("Waiting for approval")
                        : p.checksState === "pending"
                          ? gt("CI running")
                          : p.reviewDecision === "approved"
                            ? gt("Approved")
                            : gt("Ready to merge");
              const failedUrl = httpsWebUrl(p.url) ? p.url + "/checks" : null;
              return (
                <li key={p.url} className="flex flex-wrap items-center gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {p.title} <span className="text-muted-foreground">#{p.number}</span>
                    </div>
                    <div
                      className={
                        failing ? "text-xs text-destructive" : "text-xs text-muted-foreground"
                      }
                    >
                      {reason}
                    </div>
                  </div>
                  {failing && failedUrl ? (
                    <a
                      className="text-sm text-primary underline"
                      href={failedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {gt("Open failed check")}
                    </a>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => review(p, p.reviewDecision !== "approved")}
                    >
                      {p.reviewDecision === "approved"
                        ? gt("Review and merge")
                        : gt("Review changes")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {status.truncated && (
          <Link
            className="text-sm text-primary underline"
            to="/pull-requests"
            search={{ ...scope, state: "open", involvement: "all" }}
          >
            {gt("View all pull requests")}
          </Link>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{gt("What changed")}</h2>
        {chosen ? (
          <div className="space-y-3 rounded-lg border p-4">
            <select
              aria-label={gt("Pull request")}
              className="w-full rounded border bg-background p-2 text-sm"
              value={chosen.url}
              onChange={(e) => setSelected(e.target.value)}
            >
              {pulls.map((p) => (
                <option key={p.url} value={p.url}>
                  #{p.number} · {p.title}
                </option>
              ))}
            </select>
            <ChangeSummary key={chosen.url} scope={scope} pull={chosen} review={review} />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {status.open === null ? gt("Pull requests unavailable") : gt("No open pull requests")}
          </p>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{gt("What’s live?")}</h2>
        {prod ? (
          <div className="space-y-2 rounded-lg border p-4">
            <div className="font-medium">
              {gt("Deployed")} ·{" "}
              <a
                href={"https://" + prod.host + "/" + prod.repository + "/commit/" + prod.revision}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-primary underline"
              >
                {prod.revision.slice(0, 12)}
              </a>
            </div>
            <p className="text-xs text-muted-foreground">
              {prod.environment} · {new Date(prod.at).toLocaleString()}
            </p>
            {last && last !== prod && (
              <p className="text-xs">
                {gt("Latest deployment attempt")} · {last.state} · {last.revision.slice(0, 12)}
              </p>
            )}
            <h3 className="pt-2 text-sm font-medium">{gt("Merged since production")}</h3>
            {range ? (
              <>
                {Array.from(merges, ([n, title]) => (
                  <button
                    className="block text-left text-sm text-primary hover:underline"
                    key={n}
                    onClick={() =>
                      review(
                        {
                          host: prod.host,
                          repository: prod.repository,
                          number: n,
                          url: "https://" + prod.host + "/" + prod.repository + "/pull/" + n,
                        },
                        false,
                      )
                    }
                  >
                    #{n} · {title}
                  </button>
                ))}
                {range
                  .filter((c) => !c.pulls.length)
                  .map((c) => (
                    <div key={c.sha} className="text-sm">
                      {gt("Direct commit")} · {c.title} · <code>{c.sha.slice(0, 8)}</code>
                    </div>
                  ))}
                {!range.length && <p className="text-sm">{gt("Production is up to date.")}</p>}
              </>
            ) : (
              <p className="text-sm">{gt("The production comparison is unavailable.")}</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {status.production === null
              ? gt("Deployment status unavailable")
              : gt("No confirmed production deployment.")}
          </p>
        )}
      </section>
    </div>
  );
}
export function ProjectGitHubTab(scope: Scope) {
  const gt = useGT();
  const query = projectGitHubStatusQuery({
    environmentId: scope.environmentId,
    input: { projectId: scope.projectId },
  });
  const result = useAtomValue(query);
  return (
    <SidebarInset className="h-dvh min-w-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <PullRequestGlyph.pullRequest className="size-4 shrink-0" />
        <h1 className="text-sm font-semibold">{"GitHub"}</h1>
        {result._tag === "Success" ? (
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            {result.value.title}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <Link
            to="/pull-requests"
            className="text-sm text-primary hover:underline"
            search={{ ...scope, involvement: "all", state: "open" }}
          >
            {gt("Pull requests")}
          </Link>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt("Refresh")}
            onClick={() => appAtomRegistry.refresh(query)}
          >
            <RefreshCwIcon />
          </Button>
        </div>
      </WorkspacePageHeader>
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto bg-background text-foreground">
        <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-7">
          {result._tag === "Success" ? (
            <ProjectChanges key={JSON.stringify(scope)} scope={scope} status={result.value} />
          ) : (
            <p role="status">
              {result._tag === "Initial" ? gt("Loading…") : gt("Project status unavailable")}
            </p>
          )}
        </div>
      </div>
    </SidebarInset>
  );
}
