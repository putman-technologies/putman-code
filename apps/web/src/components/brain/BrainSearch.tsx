import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { secondBrainErrorMessage } from "@t3tools/client-runtime/state/second-brain";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, SecondBrainSearchHit } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react";
import { FileTextIcon, MessageSquareIcon } from "lucide-react";
import { useContext, useState } from "react";

import { secondBrain } from "~/state/secondBrain";
import { Button } from "../ui/button";

const PAGE = 40;

/** Results from every project with Second Brain on, one query per environment. */
export function BrainSearch({
  query,
  projects,
  projectLabel,
  projectKey,
  onOpen,
}: {
  readonly query: string;
  readonly projects: readonly EnvironmentProject[];
  readonly projectLabel: (project: EnvironmentProject) => string;
  readonly projectKey: (project: EnvironmentProject) => string;
  readonly onOpen: (project: EnvironmentProject, hit: SecondBrainSearchHit) => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("all");
  const only = projects.find((project) => projectKey(project) === filter);
  const environmentIds = only
    ? [only.environmentId]
    : [...new Set(projects.map((project) => project.environmentId))];
  return (
    <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
      <div className="mx-auto grid w-full max-w-3xl gap-5 px-5 py-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="me-auto min-w-0 truncate text-sm font-medium">
            {gt("Results for “{query}”", { query })}
          </h2>
          <select
            aria-label={gt("Search in")}
            className="h-7 max-w-60 rounded-md border border-input bg-background px-2 text-sm"
            value={only ? filter : "all"}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="all">{gt("All projects")}</option>
            {projects.map((project) => (
              <option key={projectKey(project)} value={projectKey(project)}>
                {projectLabel(project)}
              </option>
            ))}
          </select>
        </div>
        {environmentIds.map((environmentId) => (
          <EnvironmentResults
            key={`${environmentId}:${only?.id ?? ""}:${query}`}
            environmentId={environmentId}
            projectId={only?.id ?? null}
            query={query}
            projects={projects}
            projectLabel={projectLabel}
            onOpen={onOpen}
          />
        ))}
      </div>
    </div>
  );
}

function EnvironmentResults({
  environmentId,
  projectId,
  query,
  projects,
  projectLabel,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly query: string;
  readonly projects: readonly EnvironmentProject[];
  readonly projectLabel: (project: EnvironmentProject) => string;
  readonly onOpen: (project: EnvironmentProject, hit: SecondBrainSearchHit) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const [limit, setLimit] = useState(PAGE);
  const atom = secondBrain.search({ environmentId, input: { query, projectId, limit } });
  const result = useAtomValue(atom);
  if (result._tag === "Initial")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {gt("Searching…")}
      </p>
    );
  if (result._tag === "Failure")
    return (
      <div role="alert" className="text-sm">
        {secondBrainErrorMessage(Cause.squash(result.cause), m)}{" "}
        <Button variant="ghost" size="sm" onClick={() => registry.refresh(atom)}>
          {gt("Retry")}
        </Button>
      </div>
    );
  const hits = result.value.hits.flatMap((hit) => {
    const project = projects.find(
      (candidate) => candidate.environmentId === environmentId && candidate.id === hit.projectId,
    );
    return project ? [{ hit, project }] : [];
  });
  if (hits.length === 0)
    return (
      <p className="text-sm text-muted-foreground">{gt("Nothing in Second Brain matches.")}</p>
    );
  return (
    <ul className="grid gap-1">
      {hits.map(({ hit, project }) => {
        const Icon = hit.kind === "note" ? FileTextIcon : MessageSquareIcon;
        return (
          <li key={`${hit.projectId}:${hit.kind}:${hit.noteId ?? hit.sourceId}:${hit.entryKind}`}>
            <button
              type="button"
              className="grid w-full cursor-pointer gap-1 rounded-lg px-3 py-2 text-start hover:bg-accent"
              onClick={() => onOpen(project, hit)}
            >
              <span className="flex min-w-0 items-center gap-2 text-sm">
                <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate font-medium">
                  {hit.title || gt("Untitled chat")}
                </span>
                <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                  {projectLabel(project)}
                </span>
              </span>
              <span className="line-clamp-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">
                {hit.excerpt}
              </span>
            </button>
          </li>
        );
      })}
      {result.value.hasMore && limit < 200 ? (
        <li>
          <Button variant="outline" size="sm" onClick={() => setLimit(Math.min(200, limit + PAGE))}>
            {gt("Show more")}
          </Button>
        </li>
      ) : null}
    </ul>
  );
}
