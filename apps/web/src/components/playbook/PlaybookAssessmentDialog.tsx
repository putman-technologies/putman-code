import { useAtomValue } from "@effect/atom-react";
import { playbookErrorMessage } from "@t3tools/client-runtime/state/playbook";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  managedRuntimeModeDenial,
  type ModelSelection,
  PLAYBOOK_LIMITS,
  type PlaybookAccess,
  type PlaybookRevision,
  type PlaybookWorkflow,
  type ProjectId,
  type ProviderInstanceId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { canRunPlaybookWorkflow, extractPromptParameters } from "@t3tools/shared/playbook";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useManagedPolicy } from "~/state/managedPolicy";
import { playbook, usePlaybookWorkflowDetails } from "~/state/playbook";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { scheduledTaskDefaultModel } from "../settings/scheduledTasksSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { PlaybookStatusBadge } from "./PlaybookBadges";
import {
  PlaybookProjectRepository,
  PlaybookProjectSelect,
  useProjectBranch,
  usePlaybookProjects,
} from "./PlaybookProjectPicker";
import {
  playbookConcurrencyCeiling,
  playbookParameterValues,
  prefillPlaybookParameters,
  projectRepositoryLabel,
  suiteMemberIds,
  unionPlaybookParameters,
} from "./playbook.logic";

export type PlaybookAssessmentSourceDraft =
  | { readonly kind: "suite"; readonly suite: PlaybookWorkflow }
  | { readonly kind: "selection"; readonly workflowIds: ReadonlyArray<string> };

const DURATIONS = [null, 30, 60, 120, 240, 480, 1_440] as const;
const CONCURRENCY = [1, 2, 3, 4, 5] as const;

/**
 * Starts several workflows as agent threads after the person has seen everything that will run:
 * the project, each phase, the parameters, the model, the permission mode and the limits. The
 * mode never goes above an administrator's ceiling, and defaults to asking before acting.
 */
export function PlaybookAssessmentDialog({
  environmentId,
  source,
  workflows,
  access,
  revision,
  defaultProjectId,
  onClose,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly source: PlaybookAssessmentSourceDraft;
  readonly workflows: ReadonlyArray<PlaybookWorkflow>;
  readonly access: PlaybookAccess;
  readonly revision: PlaybookRevision;
  readonly defaultProjectId: ProjectId | null;
  readonly onClose: () => void;
  readonly onStarted: (assessmentId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const startAssessment = useAtomCommand(playbook.startAssessment, { reportFailure: false });
  const projects = usePlaybookProjects(environmentId);
  const [projectId, setProjectId] = useState(defaultProjectId);
  const project = projects.find((candidate) => candidate.id === projectId) ?? projects[0] ?? null;
  const branch = useProjectBranch(project);
  const byId = new Map(workflows.map((workflow) => [workflow.id, workflow]));
  const memberIds =
    source.kind === "suite" ? suiteMemberIds(source.suite.suite) : [...source.workflowIds];
  const members = memberIds.map((id) => ({ id, workflow: byId.get(id) ?? null }));
  const details = usePlaybookWorkflowDetails(environmentId, memberIds);
  const parameters = unionPlaybookParameters(
    details.details.map((detail) => extractPromptParameters(detail.prompt)),
  );
  const [edits, setEdits] = useState<Record<string, string>>({});
  const values = {
    ...prefillPlaybookParameters(parameters, {
      repository: projectRepositoryLabel(project?.repositoryIdentity),
      branch,
    }),
    ...edits,
  };

  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, project?.id ?? null);
  const [modelDraft, setModelDraft] = useState<ModelSelection | null>(null);
  const modelSelection =
    modelDraft !== null &&
    instanceEntries.some((entry) => entry.instanceId === modelDraft.instanceId && entry.enabled)
      ? modelDraft
      : scheduledTaskDefaultModel(settings, project, instanceEntries);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    modelSelection?.instanceId ?? null,
    modelSelection?.model ?? null,
  );

  const managedPolicy = useManagedPolicy(environmentId);
  const allowedModes = runtimeModeOptions.filter(
    (mode) => managedRuntimeModeDenial(managedPolicy, mode) === undefined,
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>("approval-required");
  const effectiveMode = allowedModes.includes(runtimeMode)
    ? runtimeMode
    : (allowedModes[0] ?? "approval-required");
  const suiteConcurrency = source.kind === "suite" ? source.suite.suite?.defaultConcurrency : 1;
  const [concurrencyDraft, setConcurrency] = useState(
    Math.min(PLAYBOOK_LIMITS.maxConcurrency, Math.max(1, suiteConcurrency ?? 1)),
  );
  const concurrencyCeiling = playbookConcurrencyCeiling(members.map((member) => member.workflow));
  const concurrency = Math.min(concurrencyDraft, concurrencyCeiling);
  const [duration, setDuration] = useState<(typeof DURATIONS)[number]>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [starting, setStarting] = useState(false);

  const all = [
    ...(source.kind === "suite" ? [source.suite] : []),
    ...members.map((member) => member.workflow),
  ];
  const missing = members.filter((member) => member.workflow === null);
  const blocked = members.filter(
    (member) => member.workflow !== null && !canRunPlaybookWorkflow(member.workflow, access),
  );
  const needsAcknowledgement = all.some(
    (workflow) => workflow !== null && workflow.status !== "approved",
  );
  const tooMany = memberIds.length > PLAYBOOK_LIMITS.workflowsPerAssessment;
  const tooFew = source.kind === "selection" && memberIds.length < 2;
  const canStart =
    project !== null &&
    modelSelection !== null &&
    missing.length === 0 &&
    blocked.length === 0 &&
    !tooMany &&
    !tooFew &&
    (!needsAcknowledgement || acknowledged) &&
    details.failure === null &&
    !details.pending &&
    !starting &&
    (source.kind !== "suite" || canRunPlaybookWorkflow(source.suite, access));

  const start = async () => {
    if (!canStart || project === null || modelSelection === null) return;
    setStarting(true);
    const result = await startAssessment({
      environmentId,
      input: {
        projectId: project.id,
        source:
          source.kind === "suite"
            ? { kind: "suite", suiteId: source.suite.id }
            : { kind: "selection", workflowIds: memberIds },
        parameters: playbookParameterValues(values, parameters),
        concurrency,
        modelSelection,
        runtimeMode: effectiveMode,
        maxDurationMinutes: duration,
        acknowledgeDrafts: needsAcknowledgement && acknowledged,
        commit: revision.commit,
      },
    });
    setStarting(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        toastManager.add({
          type: "error",
          title: gt`The assessment didn't start`,
          description: playbookErrorMessage(squashAtomCommandFailure(result), m),
        });
      return;
    }
    toastManager.add({ type: "success", title: gt`Assessment started` });
    onStarted(result.value.assessmentId);
  };

  const count = memberIds.length;
  const projectTitle = project?.title ?? "";
  const durationLabel = (minutes: (typeof DURATIONS)[number]) =>
    minutes === null
      ? gt`No time limit`
      : minutes < 60
        ? gt`${{ minutes }} minutes`
        : gt`${plural(
            { count: minutes / 60 },
            {
              one: part`${{ count: minutes / 60 }} hour`,
              other: part`${{ count: minutes / 60 }} hours`,
            },
          )}`;
  const phases =
    source.kind === "suite"
      ? (source.suite.suite?.phases ?? [])
      : [
          {
            id: "selection",
            title: gt`All selected workflows`,
            workflowIds: memberIds,
            execution: "parallel-allowed" as const,
            dependsOn: [],
          },
        ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !starting) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {source.kind === "suite" ? (
              <T>
                Run <Var>{source.suite.title}</Var> as a coordinated assessment
              </T>
            ) : (
              <T>Run the selected workflows as an assessment</T>
            )}
          </DialogTitle>
          <DialogDescription>
            <T>
              Each workflow runs in its own agent thread with the model and permissions you choose
              here. Review the plan before you start.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-5">
            <section className="grid gap-1.5">
              <Label>{gt`Project`}</Label>
              {projects.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {gt`Add a project on this environment to run an assessment in it.`}
                </p>
              ) : (
                <>
                  <PlaybookProjectSelect
                    projects={projects}
                    value={project?.id ?? null}
                    onChange={setProjectId}
                  />
                  {project ? <PlaybookProjectRepository project={project} /> : null}
                </>
              )}
            </section>

            <section className="grid gap-2">
              <h3 className="text-sm font-medium">{gt`Plan`}</h3>
              <ol className="grid gap-2">
                {phases.map((phase, index) => (
                  <li key={phase.id} className="grid gap-1 rounded-md border p-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-medium">
                        <T>
                          Phase <Var>{index + 1}</Var>: <Var>{phase.title}</Var>
                        </T>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {phase.execution === "parallel-allowed"
                          ? gt`Runs side by side, up to the concurrency limit`
                          : gt`Runs one at a time`}
                      </span>
                    </div>
                    {phase.dependsOn.length > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        <T>
                          Waits for: <Var>{phase.dependsOn.join(", ")}</Var>
                        </T>
                      </p>
                    ) : null}
                    <ul className="grid gap-1">
                      {phase.workflowIds.map((id) => {
                        const workflow = byId.get(id);
                        return (
                          <li key={id} className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="text-xs text-muted-foreground">{id}</span>
                            <span className="min-w-0 truncate">{workflow?.title ?? id}</span>
                            {workflow ? (
                              <PlaybookStatusBadge status={workflow.status} />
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
              {blocked.length > 0 ? (
                <p role="alert" className="text-sm text-warning-foreground">
                  <T>
                    These workflows can't run from this device:{" "}
                    <Var>{blocked.map((member) => member.id).join(", ")}</Var>
                  </T>
                </p>
              ) : null}
              {tooMany ? (
                <p role="alert" className="text-sm text-warning-foreground">
                  <T>
                    An assessment runs at most <Var>{PLAYBOOK_LIMITS.workflowsPerAssessment}</Var>{" "}
                    workflows.
                  </T>
                </p>
              ) : null}
            </section>

            <section className="grid gap-2">
              <h3 className="text-sm font-medium">{gt`Parameters`}</h3>
              {details.failure !== null ? (
                <p role="alert" className="text-sm text-warning-foreground">
                  {gt`Some workflow files couldn't be read. Close this and try again.`}
                </p>
              ) : details.pending ? (
                <Skeleton className="h-8 w-full" />
              ) : parameters.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {gt`These prompts have no placeholders to fill in.`}
                </p>
              ) : (
                parameters.map((parameter, index) => (
                  <div key={parameter.key} className="grid gap-1.5">
                    <Label htmlFor={`playbook-assessment-parameter-${index}`}>
                      {parameter.key}
                    </Label>
                    <Input
                      id={`playbook-assessment-parameter-${index}`}
                      dir="auto"
                      maxLength={PLAYBOOK_LIMITS.parameterValueChars}
                      value={values[parameter.key] ?? ""}
                      placeholder={gt`Leave blank to keep the placeholder`}
                      onChange={(event) =>
                        setEdits((previous) => ({
                          ...previous,
                          [parameter.key]: event.target.value,
                        }))
                      }
                    />
                  </div>
                ))
              )}
            </section>

            <section className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label>{gt`Model`}</Label>
                <ProviderModelPicker
                  environmentId={environmentId}
                  disabled={starting}
                  activeInstanceId={
                    modelSelection?.instanceId ??
                    instanceEntries[0]?.instanceId ??
                    ("" as ProviderInstanceId)
                  }
                  model={modelSelection?.model ?? ""}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  isComposerOwned={false}
                  triggerClassName={`${SETTINGS_PICKER_TRIGGER_CLASSNAME} w-full text-start`}
                  onInstanceModelChange={(instanceId, model) =>
                    setModelDraft(createModelSelection(instanceId, model))
                  }
                />
              </div>
              <div className="grid gap-1.5">
                <Label>{gt`Permissions`}</Label>
                <Select
                  value={effectiveMode}
                  onValueChange={(next) => {
                    if (next !== null) setRuntimeMode(next);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Permissions`}>
                    <SelectValue>
                      {(mode: RuntimeMode) => m(runtimeModeConfig[mode].label)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {allowedModes.map((mode) => (
                      <SelectItem key={mode} hideIndicator value={mode}>
                        {m(runtimeModeConfig[mode].label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label>{gt`Threads at once`}</Label>
                <Select
                  value={concurrency}
                  onValueChange={(next) => {
                    if (next !== null) setConcurrency(next);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Threads at once`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {CONCURRENCY.filter((value) => value <= concurrencyCeiling).map((value) => (
                      <SelectItem key={value} hideIndicator value={value}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {concurrencyCeiling === 1 ? (
                  <p className="text-muted-foreground text-xs">
                    {gt`One at a time, because a workflow here can change files.`}
                  </p>
                ) : null}
              </div>
              <div className="grid gap-1.5">
                <Label>{gt`Stop starting threads after`}</Label>
                <Select value={duration} onValueChange={(next) => setDuration(next)}>
                  <SelectTrigger size="sm" aria-label={gt`Stop starting threads after`}>
                    <SelectValue>
                      {(minutes: (typeof DURATIONS)[number]) => durationLabel(minutes)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {DURATIONS.map((minutes) => (
                      <SelectItem key={String(minutes)} hideIndicator value={minutes}>
                        {durationLabel(minutes)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </section>

            {needsAcknowledgement ? (
              <label className="flex items-start gap-3 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={acknowledged}
                  onCheckedChange={(checked) => setAcknowledged(checked === true)}
                />
                <T>
                  Some of these workflows are still in review and their prompts may change. I'll
                  review what they find before acting on it.
                </T>
              </label>
            ) : null}

            <p className="text-sm font-medium">
              {gt`${plural(
                { count },
                {
                  one: part`This starts ${{ count }} agent thread in ${{ project: projectTitle }}. Nothing else runs without you.`,
                  other: part`This starts ${{ count }} agent threads in ${{ project: projectTitle }}. Nothing else runs without you.`,
                },
              )}`}
            </p>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={starting} onClick={onClose}>
            {gt`Cancel`}
          </Button>
          <Button disabled={!canStart} onClick={() => void start()}>
            {gt`Start assessment`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
