import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { GitBranchIcon } from "lucide-react";

import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { projectRepositoryLabel } from "./playbook.logic";

/** Projects a playbook prompt can run in on one environment: real, unarchived projects. */
export function usePlaybookProjects(
  environmentId: EnvironmentId | null,
): ReadonlyArray<EnvironmentProject> {
  return useProjects().filter(
    (project) =>
      project.environmentId === environmentId && project.isScratch !== true && !project.archivedAt,
  );
}

/** The branch the project's checkout is on, or null while unknown. */
export function useProjectBranch(project: EnvironmentProject | null): string | null {
  const status = useEnvironmentQuery(
    project === null
      ? null
      : vcsEnvironment.status({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot },
        }),
  );
  return status.data?.refName ?? null;
}

export function PlaybookProjectSelect({
  projects,
  value,
  onChange,
  disabled,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly value: ProjectId | null;
  readonly onChange: (projectId: ProjectId) => void;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const titles = new Map(projects.map((project) => [project.id, project.title]));
  return (
    <Select
      value={value}
      disabled={disabled === true || projects.length === 0}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Project`}>
        <SelectValue>
          {(projectId: ProjectId | null) =>
            projectId === null ? gt`Choose a project` : (titles.get(projectId) ?? gt`Project`)
          }
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {projects.map((project) => (
          <SelectItem key={project.id} hideIndicator value={project.id}>
            {project.title}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** "owner/name · branch" for the project the prompt will work on. */
export function PlaybookProjectRepository({ project }: { readonly project: EnvironmentProject }) {
  const branch = useProjectBranch(project);
  const repository = projectRepositoryLabel(project.repositoryIdentity);
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">
        {repository === null ? (
          <T>This project has no remote repository.</T>
        ) : branch === null ? (
          repository
        ) : (
          <T>
            <Var>{repository}</Var> on <Var>{branch}</Var>
          </T>
        )}
      </span>
    </p>
  );
}
