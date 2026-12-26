import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { playbookErrorMessage } from "@t3tools/client-runtime/state/playbook";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PlaybookAccess, PlaybookWorkflow, ThreadId } from "@t3tools/contracts";
import {
  canRunPlaybookWorkflow,
  composePlaybookPrompt,
  extractPromptParameters,
} from "@t3tools/shared/playbook";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { playbook, usePlaybookLibrary } from "~/state/playbook";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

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
import { Radio, RadioGroup } from "../ui/radio-group";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { PlaybookKindBadge, PlaybookModeBadge, PlaybookStatusBadge } from "./PlaybookBadges";
import {
  PlaybookProjectRepository,
  PlaybookProjectSelect,
  useProjectBranch,
  usePlaybookProjects,
} from "./PlaybookProjectPicker";
import {
  playbookParameterValues,
  playbookSuiteApproval,
  prefillPlaybookParameters,
  projectRepositoryLabel,
} from "./playbook.logic";
import { closePlaybookRun, type PlaybookRunRequest } from "./playbookRunStore";
import { usePlaybookComposerPlacement } from "./usePlaybookComposerPlacement";

const STEPS = 4;

/** Why a workflow cannot run from this device, or null when it can. */
export function usePlaybookRunBlocker() {
  const gt = useGT();
  return (workflow: PlaybookWorkflow, access: PlaybookAccess): string | null => {
    if (canRunPlaybookWorkflow(workflow, access)) return null;
    if (!access.canRun) return gt`This device can read the playbook but not run its workflows.`;
    if (workflow.status === "rejected" || workflow.status === "deprecated")
      return gt`Retired and rejected workflows can't be run.`;
    return gt`Workflows still in review can't be run from this device.`;
  };
}

/**
 * Puts one workflow's prompt, or a suite's coordinator prompt, in a composer. The person confirms
 * the project, reads the whole prompt, fills its placeholders and picks the composer. The model is
 * chosen in the composer, and nothing is sent until the person sends it.
 */
export function PlaybookRunDialog({ request }: { readonly request: PlaybookRunRequest }) {
  const gt = useGT();
  const m = useMessages();
  const handleNewThread = useNewThreadHandler();
  const recordInsert = useAtomCommand(playbook.recordInsert, { reportFailure: false });
  const placement = usePlaybookComposerPlacement();
  const runBlocker = usePlaybookRunBlocker();
  const library = usePlaybookLibrary(request.environmentId);
  const detailQuery = useEnvironmentQuery(
    playbook.workflow({
      environmentId: request.environmentId,
      input: { workflowId: request.workflowId },
    }),
  );
  const projects = usePlaybookProjects(request.environmentId);
  const [projectId, setProjectId] = useState(
    request.projectId ?? request.current?.projectId ?? null,
  );
  const project = projects.find((candidate) => candidate.id === projectId) ?? projects[0] ?? null;
  const branch = useProjectBranch(project);
  const [step, setStep] = useState(0);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [acknowledged, setAcknowledged] = useState(false);
  const [destination, setDestination] = useState<"new" | "current">(
    request.current === null ? "new" : "current",
  );
  const [inserting, setInserting] = useState(false);

  const ready = library.data?.state === "ready" ? library.data : null;
  const detail = detailQuery.data;
  const workflow = detail?.workflow ?? null;
  const blocker = ready !== null && workflow !== null ? runBlocker(workflow, ready.access) : null;
  const suiteApproval =
    workflow?.kind === "suite" && ready !== null
      ? playbookSuiteApproval(workflow, ready.workflows)
      : null;
  const needsAcknowledgement =
    workflow !== null && (workflow.status !== "approved" || suiteApproval?.approved === false);
  const parameters = detail === null ? [] : extractPromptParameters(detail.prompt);
  const prefilled = prefillPlaybookParameters(parameters, {
    repository: projectRepositoryLabel(project?.repositoryIdentity),
    branch,
  });
  const values = { ...prefilled, ...edits };
  const composed =
    detail === null
      ? ""
      : composePlaybookPrompt({
          workflow: detail.workflow,
          revision: detail.revision,
          prompt: detail.prompt,
          values: playbookParameterValues(values, parameters),
        });
  const current = request.current;
  const currentFits =
    current !== null &&
    project !== null &&
    current.environmentId === request.environmentId &&
    current.projectId === project.id;
  const useCurrent = destination === "current" && currentFits;
  const canInsert =
    detail !== null &&
    project !== null &&
    blocker === null &&
    (!needsAcknowledgement || acknowledged) &&
    !inserting;

  const insert = async () => {
    if (!canInsert || detail === null || project === null) return;
    setInserting(true);
    let target: ComposerThreadTarget;
    let threadId: ThreadId | null;
    if (useCurrent && current !== null) {
      target = current.target;
      threadId = current.threadId;
    } else {
      const created = await handleNewThread(scopeProjectRef(project.environmentId, project.id));
      if (created === null) {
        setInserting(false);
        toastManager.add({ type: "error", title: gt`Couldn't open a new thread in this project.` });
        return;
      }
      target = created.draftId;
      threadId = created.threadId;
    }
    const placed = await placement.place(target, composed);
    setInserting(false);
    if (!placed) return;
    closePlaybookRun();
    const result = await recordInsert({
      environmentId: request.environmentId,
      input: {
        workflowId: detail.workflow.id,
        commit: detail.revision.commit,
        projectId: project.id,
        threadId,
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        toastManager.add({
          type: "warning",
          title: gt`The prompt is in the composer, but the run wasn't added to the playbook history.`,
          description: playbookErrorMessage(squashAtomCommandFailure(result), m),
        });
      return;
    }
    toastManager.add({
      type: "info",
      title: gt`Playbook prompt added`,
      description: gt`Read it, choose a model in the composer, then send it.`,
    });
  };

  const title = workflow?.title ?? request.workflowId;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !inserting) closePlaybookRun();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>
              Run <Var>{title}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Step <Var>{step + 1}</Var> of <Var>{STEPS}</Var>. The prompt goes into a composer for
              you to review; nothing is sent until you send it.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {detailQuery.error !== null && detail === null ? (
            <div role="alert" className="grid gap-2 text-sm">
              <p>{playbookErrorMessage(detailQuery.failure, m)}</p>
              <div>
                <Button variant="outline" size="sm" onClick={() => detailQuery.refresh()}>
                  {gt`Retry`}
                </Button>
              </div>
            </div>
          ) : detail === null || workflow === null ? (
            <div role="status" aria-label={gt`Loading the workflow`} className="grid gap-2">
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : step === 0 ? (
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium">{workflow.title}</span>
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
              </div>
              <div className="grid gap-1.5">
                <Label>{gt`Project`}</Label>
                {projects.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {gt`Add a project on this environment to run playbook prompts in it.`}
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
              </div>
              {blocker !== null ? (
                <p role="alert" className="text-sm text-warning-foreground">
                  {blocker}
                </p>
              ) : null}
            </div>
          ) : step === 1 ? (
            <div className="grid gap-2">
              <p className="text-sm text-muted-foreground">
                {gt`This is the whole prompt from the playbook, as plain text. Read it before you continue.`}
              </p>
              <pre className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
                {detail.prompt}
              </pre>
            </div>
          ) : step === 2 ? (
            <div className="grid gap-4">
              {parameters.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {gt`This prompt has no placeholders to fill in.`}
                </p>
              ) : (
                <div className="grid gap-3">
                  {parameters.map((parameter, index) => (
                    <div key={parameter.key} className="grid gap-1.5">
                      <Label htmlFor={`playbook-parameter-${index}`}>{parameter.key}</Label>
                      <Input
                        id={`playbook-parameter-${index}`}
                        dir="auto"
                        maxLength={2_000}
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
                  ))}
                </div>
              )}
              <div className="grid gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">{gt`Preview`}</span>
                <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
                  {composed}
                </pre>
              </div>
            </div>
          ) : (
            <div className="grid gap-4">
              <RadioGroup
                aria-label={gt`Where to put the prompt`}
                value={useCurrent ? "current" : "new"}
                onValueChange={(value) => setDestination(value === "current" ? "current" : "new")}
              >
                <label className="flex cursor-pointer items-center gap-3 text-sm">
                  <Radio value="new" />
                  <T>
                    A new thread in <Var>{project?.title ?? ""}</Var>
                  </T>
                </label>
                <label
                  className="flex cursor-pointer items-center gap-3 text-sm aria-disabled:cursor-not-allowed aria-disabled:opacity-64"
                  aria-disabled={!currentFits}
                >
                  <Radio value="current" disabled={!currentFits} />
                  {currentFits ? (
                    <T>This thread's composer</T>
                  ) : (
                    <T>This thread's composer (only for a thread in the same project)</T>
                  )}
                </label>
              </RadioGroup>
              {needsAcknowledgement ? (
                <label className="flex items-start gap-3 text-sm">
                  <Checkbox
                    className="mt-0.5"
                    checked={acknowledged}
                    onCheckedChange={(checked) => setAcknowledged(checked === true)}
                  />
                  {suiteApproval !== null && workflow.status === "approved" ? (
                    <T>
                      Some workflows in this suite are still in review. I'll review what they find
                      before acting on it.
                    </T>
                  ) : (
                    <T>
                      This workflow is still in review and its prompt may change. I'll review what
                      it finds before acting on it.
                    </T>
                  )}
                </label>
              ) : null}
              <p className="text-sm text-muted-foreground">
                {gt`Choose the model in the composer's picker. The prompt is not sent until you send it.`}
              </p>
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          {step > 0 ? (
            <Button variant="outline" disabled={inserting} onClick={() => setStep(step - 1)}>
              {gt({ context: "button, previous step" })`Back`}
            </Button>
          ) : (
            <Button variant="outline" onClick={() => closePlaybookRun()}>
              {gt`Cancel`}
            </Button>
          )}
          {step < STEPS - 1 ? (
            <Button
              disabled={detail === null || project === null || blocker !== null}
              onClick={() => setStep(step + 1)}
            >
              {gt({ context: "button, next step" })`Next`}
            </Button>
          ) : (
            <Button disabled={!canInsert} onClick={() => void insert()}>
              {gt`Put in composer`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
      {placement.dialog}
    </Dialog>
  );
}
