import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId, ProjectId, RepoWorkflow } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { useProject } from "~/state/entities";
import { shipEnvironment, useOffersShip } from "~/state/ship";
import { useAtomCommand } from "~/state/use-atom-command";
import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const NONE = "none";

/**
 * The workflow a chat's Deploy button runs, for one project with a GitHub repository. The list
 * is read when the picker opens: the workflows on the default branch that can run by hand.
 */
export function DeployWorkflowRow(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["deployWorkflow"]);
  const offers = useOffersShip(props.environmentId);
  const project = useProject(scopeProjectRef(props.environmentId, props.projectId));
  const repository = sourceControlClients.repositorySelector(project?.repositoryIdentity);
  const list = useAtomCommand(shipEnvironment.deploy, { reportFailure: false });
  const [workflows, setWorkflows] = useState<ReadonlyArray<RepoWorkflow> | null>(null);
  const [error, setError] = useState("");
  const loading = useRef(false);
  const saved = settings.deployWorkflow;

  if (!offers || repository === null || project?.repositoryIdentity?.provider !== "github") {
    return null;
  }

  const load = async () => {
    if (loading.current || workflows !== null) return;
    loading.current = true;
    setError("");
    const result = await list({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, repository, request: { kind: "list" } },
    }).finally(() => {
      loading.current = false;
    });
    if (result._tag === "Failure") {
      setError(
        readableFailure(
          squashAtomCommandFailure(result),
          gt`Check the server's GitHub access and try again.`,
        ),
      );
      return;
    }
    if (result.value.kind === "list") setWorkflows(result.value.workflows);
  };

  const choose = (value: string | null) => {
    if (value === null) return;
    if (value === NONE) {
      updateSettings({ deployWorkflow: null });
      return;
    }
    const workflow = workflows?.find((candidate) => String(candidate.id) === value);
    if (workflow === undefined) return;
    updateSettings({
      deployWorkflow: { id: workflow.id, name: workflow.name, file: workflow.file },
    });
  };

  const labelOf = (value: string | null): string => {
    if (value === null) return gt({ context: "values differ across targets" })`Mixed`;
    if (value === NONE) return gt`None`;
    const listed = workflows?.find((candidate) => String(candidate.id) === value);
    if (listed !== undefined) return listed.name;
    return saved !== null && String(saved.id) === value ? saved.name : value;
  };

  return (
    <SettingsRow
      serverScoped
      settingKeys={["deployWorkflow"]}
      mixed={mixed}
      id="deploy-workflow"
      title={gt`Deploy workflow`}
      description={
        error ||
        gt`The GitHub Actions workflow a chat's Deploy button runs on the default branch. It needs a workflow_dispatch trigger.`
      }
      resetAction={
        saved !== null ? (
          <SettingResetButton
            ariaLabel={gt`Remove the deploy workflow`}
            tooltip={gt`No Deploy button`}
            onClick={() => updateSettings({ deployWorkflow: null })}
          />
        ) : null
      }
      control={
        <Select
          value={mixed ? null : saved === null ? NONE : String(saved.id)}
          onValueChange={choose}
          onOpenChange={(open) => {
            if (open) void load();
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Deploy workflow`}>
            <SelectValue>{labelOf}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={NONE}>
              <T>None</T>
            </SelectItem>
            {saved !== null && !(workflows ?? []).some((candidate) => candidate.id === saved.id) ? (
              <SelectItem value={String(saved.id)}>{saved.name}</SelectItem>
            ) : null}
            {(workflows ?? []).map((workflow) => (
              <SelectItem key={workflow.id} value={String(workflow.id)}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{workflow.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{workflow.file}</span>
                </span>
              </SelectItem>
            ))}
            {workflows === null && error === "" ? (
              <div role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
                <T>Loading workflows…</T>
              </div>
            ) : null}
            {workflows !== null && workflows.length === 0 ? (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">
                <T>No workflow on the default branch can run by hand.</T>
              </div>
            ) : null}
          </SelectPopup>
        </Select>
      }
    />
  );
}
