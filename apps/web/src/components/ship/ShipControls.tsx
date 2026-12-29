import { resolvePullRequestDetailChecks } from "@t3tools/client-runtime/pull-request-checks";
import { canActInThread } from "@t3tools/client-runtime/state/people";
import {
  selectEnvironmentQueryData,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type ProjectId,
  type PullRequestMergeMethod,
  type PullRequestRef,
  type RepoWorkflow,
  runningDeploy,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { RocketIcon, TriangleAlertIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { useEnvironmentPeople } from "~/state/people";
import { pullRequestEnvironment } from "~/state/pullRequests";
import {
  useEnvironmentQuery,
  useEnvironmentQueryIsNewer,
  useEnvironmentQuerySelector,
  useEnvironmentQueryRefresh,
} from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { shipEnvironment, useOffersShip, useThreadShipEvents } from "~/state/ship";
import { useGitStackedAction } from "~/state/sourceControlActions";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";
import { useQuietThreadShell } from "~/state/entities";
import { useUiStateStore } from "~/uiStateStore";

import {
  allowedPullRequestMergeMethods,
  buildFixFindingsHandoff,
  buildResolveConflictsPrompt,
  readableFailure,
  resolvePullRequestMergeMethod,
} from "../pullRequest/pullRequestDetail.logic";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { PullRequestCheckStatusIcon } from "../pullRequest/pullRequestPresentation";
import {
  initialWorkflowInputs,
  RepoWorkflowFields,
  workflowInputsComplete,
  workflowInputsToSend,
} from "../pullRequest/RepoWorkflowFields";
import {
  usePullRequestActionRunner,
  usePullRequestDefaultMergeMethodResolver,
  writeHandoffToComposer,
} from "../pullRequest/usePullRequestActions";
import { useThreadDisplayedPullRequest } from "../ThreadStatusIndicators";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { resolveShipMergeState, type ShipMergeState } from "./ship.logic";

const RememberedInputs = Schema.Record(Schema.String, Schema.String);

/**
 * Merge and Deploy in a chat's header. Shown on a server that has them, to the owner and to
 * the member who started the thread, in a project with a GitHub repository.
 */
export function ThreadShipControls({
  environmentId,
  threadId,
  project,
}: {
  environmentId: EnvironmentId;
  threadId: string;
  project: EnvironmentProject | null;
}) {
  const offers = useOffersShip(environmentId);
  const thread = useQuietThreadShell(scopeThreadRef(environmentId, threadId as never));
  const people = useEnvironmentPeople(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const repository = sourceControlClients.repositorySelector(project?.repositoryIdentity);
  if (
    !offers ||
    !canWrite ||
    thread === null ||
    project === null ||
    repository === null ||
    project.repositoryIdentity?.provider !== "github" ||
    !canActInThread(thread, people)
  ) {
    return null;
  }
  return (
    <ShipControlsForThread
      environmentId={environmentId}
      thread={thread}
      project={project}
      repository={repository}
    />
  );
}

function mergeMethodLabel(method: PullRequestMergeMethod, gt: ReturnType<typeof useGT>) {
  switch (method) {
    case "squash":
      return gt`Squash`;
    case "rebase":
      return gt`Rebase`;
    case "merge":
      return gt`Merge commit`;
    default:
      return gt`Fast-forward`;
  }
}

function ShipControlsForThread({
  environmentId,
  thread,
  project,
  repository,
}: {
  environmentId: EnvironmentId;
  thread: EnvironmentThreadShell;
  project: EnvironmentProject;
  repository: string;
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const projectId = project.id as ProjectId;
  // The server routes by project and repository; the project's own host applies.
  const host: string | undefined = undefined;
  const gitCwd = projectScriptCwd({
    project: { cwd: project.workspaceRoot },
    worktreePath: thread.worktreePath ?? null,
  });
  const statusQuery = useEnvironmentQuery(
    vcsEnvironment.status({ environmentId, input: { cwd: gitCwd } }),
  );
  const status = statusQuery.data ?? null;
  const displayed = useThreadDisplayedPullRequest(
    environmentId,
    thread,
    status?.pr ?? null,
    status?.sourceControlProvider,
  );
  const number = displayed.number;
  const linked = displayed.currentLink;
  const reference: PullRequestRef | null =
    number === undefined
      ? null
      : linked
        ? { projectId, host: linked.host, repository: linked.repository, number: linked.number }
        : { projectId, repository, number, ...(host === undefined ? {} : { host }) };
  const detailAtom =
    reference === null
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: { ...reference, allowStale: false },
        });
  const detailData = useEnvironmentQuerySelector(detailAtom, selectEnvironmentQueryData);
  const detailQuery = useEnvironmentQueryRefresh(detailAtom);
  const checksAtom =
    reference !== null && detailData !== null
      ? pullRequestEnvironment.checks({ environmentId, input: reference })
      : null;
  const checksData = useEnvironmentQuerySelector(checksAtom, selectEnvironmentQueryData);
  const checksQuery = useEnvironmentQueryRefresh(checksAtom);
  const checksAreNewer = useEnvironmentQueryIsNewer(checksAtom, detailAtom);
  const detail = resolvePullRequestDetailChecks(detailData, checksData, checksAreNewer);

  const events = useThreadShipEvents(environmentId, thread.id);
  const deploying = runningDeploy(events, thread.id);
  const deployWorkflow = useEnvironmentSettings(
    environmentId,
    (settings) => resolveProjectSettings(settings, projectId).settings.deployWorkflow,
  );

  const mergeState: ShipMergeState = resolveShipMergeState({
    hasPullRequest: number !== undefined,
    linkedState: displayed.pr?.state ?? null,
    detail,
    branch:
      status === null
        ? null
        : {
            isDefaultRef: status.isDefaultRef,
            hasWork:
              status.hasWorkingTreeChanges ||
              status.aheadCount > 0 ||
              (status.aheadOfDefaultCount ?? 0) > 0,
          },
  });

  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    projectId,
  );
  const allowedMethods = allowedPullRequestMergeMethods(detail);
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const defaultMethod = resolvePullRequestMergeMethod(
    allowedMethods,
    null,
    resolveProjectDefaultMergeMethod(),
    lastSelectedMergeMethod,
  );
  const [mergeOpen, setMergeOpen] = useState(false);
  const [chosenMethod, setChosenMethod] = useState<PullRequestMergeMethod | null>(null);
  const [deployAfterMerge, setDeployAfterMerge] = useState(false);
  const deploy = useDeployDialog({
    environmentId,
    threadId: thread.id,
    projectId,
    repository,
    host,
    workflowId: deployWorkflow?.id ?? null,
    workflowFile: deployWorkflow?.file ?? "",
    projectName: project.title,
    unmerged: mergeState.kind !== "hidden" && mergeState.kind !== "merged",
    canMergeFirst: mergeState.kind === "ready",
    onMergeFirst: () => {
      setDeployAfterMerge(true);
      setMergeOpen(true);
    },
  });
  // Closing without merging drops a "Merge, then deploy" choice.
  const closeMerge = () => {
    setMergeOpen(false);
    setDeployAfterMerge(false);
  };
  const method =
    chosenMethod !== null && allowedMethods.includes(chosenMethod) ? chosenMethod : defaultMethod;
  const terminology = sourceControlClients.get("github").changeRequest;

  const recordMerge = useAtomCommand(shipEnvironment.recordMerge, { reportFailure: false });
  const { pendingAction, perform } = usePullRequestActionRunner({
    environmentId,
    reference,
    headSha: detail?.headSha,
    terminology,
    onSuccess: (action) => {
      checksQuery.refresh();
      detailQuery.refresh();
      if (action !== "merge" || detail === null || reference === null) return;
      setMergeOpen(false);
      void recordMerge({
        environmentId,
        input: {
          threadId: thread.id,
          merge: {
            number: detail.number,
            url: detail.url,
            title: detail.title,
            baseBranch: detail.baseBranch,
            method: method ?? null,
          },
        },
      });
      if (deployAfterMerge) {
        setDeployAfterMerge(false);
        deploy.open();
      }
    },
    onFailure: () => detailQuery.refresh(),
  });

  const runGitAction = useGitStackedAction({ environmentId, cwd: gitCwd });
  const [openingPr, setOpeningPr] = useState(false);
  const openPullRequest = async () => {
    if (openingPr) return;
    setOpeningPr(true);
    const result = await runGitAction
      .run({
        actionId: randomUUID(),
        action: "commit_push_pr",
        threadId: thread.id,
        projectId,
      })
      .finally(() => setOpeningPr(false));
    statusQuery.refresh();
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not open the pull request`,
        description: readableFailure(
          squashAtomCommandFailure(result),
          gt`Check the branch and your GitHub access, then try again.`,
        ),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Pull request opened`,
      description: gt`Press Merge when its checks pass.`,
    });
  };

  const handOff = (prompt: string) => {
    writeHandoffToComposer(threadRef, { prompt });
    toastManager.add({
      type: "success",
      title: gt`Added to the composer`,
      description: gt`The task is in the composer. Read it over, then send.`,
    });
  };
  const askToResolve = () => {
    if (detail === null) return;
    handOff(
      buildResolveConflictsPrompt({
        number: detail.number,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        inThisThread: true,
      }),
    );
  };
  const askToFixChecks = () => {
    if (detail === null) return;
    const task = buildFixFindingsHandoff({
      number: detail.number,
      title: detail.title,
      url: detail.url,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      state: detail.state,
      isDraft: detail.isDraft,
      reviewThreads: [],
      comments: [],
      checks: detail.checks,
      commentsTruncated: false,
      inThisThread: true,
    });
    writeHandoffToComposer(threadRef, task);
    toastManager.add({
      type: "success",
      title: gt`Added to the composer`,
      description: gt`The task is in the composer. Read it over, then send.`,
    });
  };

  const busy = pendingAction !== null || openingPr;
  const mergeButton = (() => {
    const icon = busy ? (
      <Spinner className="size-3.5" />
    ) : (
      <PullRequestGlyph.merged aria-hidden className="size-3.5" />
    );
    switch (mergeState.kind) {
      case "hidden":
      case "closed":
        return null;
      case "loading":
        return {
          label: gt`Merge`,
          tooltip: gt`Reading the pull request…`,
          disabled: true,
          tone: "outline" as const,
          icon: <Spinner className="size-3.5" />,
          onClick: () => {},
        };
      case "open-pr":
        return {
          label: gt`Open PR & merge`,
          tooltip: gt`Commit this chat's changes, push the branch and open a pull request`,
          disabled: busy,
          tone: "default" as const,
          icon: busy ? (
            <Spinner className="size-3.5" />
          ) : (
            <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />
          ),
          onClick: () => void openPullRequest(),
        };
      case "ready":
        return {
          label: gt`Merge #${{ number: number ?? 0 }}`,
          tooltip: gt`Checks passed. Review and merge the pull request.`,
          disabled: busy,
          tone: "default" as const,
          icon,
          onClick: () => setMergeOpen(true),
        };
      case "checks-running":
        return {
          label: gt`Checks running`,
          tooltip: mergeState.canAutoMerge
            ? gt`Merge it as soon as its checks pass`
            : gt`Waiting for the pull request's checks`,
          disabled: busy || !mergeState.canAutoMerge,
          tone: "outline" as const,
          icon: <Spinner className="size-3.5" />,
          onClick: () => void perform("enable-auto-merge", method),
        };
      case "auto-merge-on":
        return {
          label: gt`Merging when ready`,
          tooltip: gt`GitHub merges it once its checks pass`,
          disabled: busy,
          tone: "outline" as const,
          icon: <Spinner className="size-3.5" />,
          onClick: () => void perform("disable-auto-merge"),
        };
      case "conflicts":
        return {
          label: gt`Fix conflicts`,
          tooltip: gt`Ask this chat's agent to resolve the merge conflicts`,
          disabled: false,
          tone: "outline" as const,
          icon: <TriangleAlertIcon aria-hidden className="size-3.5 text-destructive" />,
          onClick: askToResolve,
        };
      case "failing-checks":
        return {
          label: gt`Fix checks`,
          tooltip: gt`Ask this chat's agent to fix the failing checks`,
          disabled: false,
          tone: "outline" as const,
          icon: <TriangleAlertIcon aria-hidden className="size-3.5 text-destructive" />,
          onClick: askToFixChecks,
        };
      case "draft":
        return {
          label: gt`Mark ready`,
          tooltip: gt`It's a draft. Mark it ready for review so it can merge.`,
          disabled: busy,
          tone: "outline" as const,
          icon,
          onClick: () => void perform("ready"),
        };
      case "blocked":
        return {
          label: gt`Can't merge yet`,
          tooltip: gt`GitHub won't merge it yet: it may need a review, or a branch rule blocks it. Open it on GitHub to see why.`,
          disabled: false,
          tone: "outline" as const,
          icon: <TriangleAlertIcon aria-hidden className="size-3.5" />,
          onClick: () => {
            if (detail !== null) void readLocalApi()?.shell.openExternal(detail.url);
          },
        };
      case "merged":
        return {
          label: gt`Merged`,
          tooltip: gt`This chat's pull request is merged`,
          disabled: false,
          tone: "merged" as const,
          icon: <PullRequestGlyph.merged aria-hidden className="size-3.5" />,
          onClick: () => {
            const url = detail?.url ?? displayed.url;
            if (url) void readLocalApi()?.shell.openExternal(url);
          },
        };
    }
  })();

  const deployButton =
    deployWorkflow === null
      ? null
      : deploying !== null
        ? {
            label: gt`Deploying…`,
            tooltip: gt`Open the deploy run on GitHub`,
            icon: <Spinner className="size-3.5" />,
            onClick: () => void readLocalApi()?.shell.openExternal(deploying.deploy.url),
          }
        : {
            label: gt`Deploy`,
            tooltip: gt`Run ${{ workflow: deployWorkflow.file }} on GitHub`,
            icon: <RocketIcon aria-hidden className="size-3.5" />,
            onClick: () => deploy.open(),
          };

  if (mergeButton === null && deployButton === null) return null;
  return (
    <div className="flex shrink-0 items-center gap-1.5" data-testid="ship-controls">
      {mergeButton !== null ? (
        <SharedTooltipTrigger
          render={
            <Button
              size="xs"
              variant={mergeButton.tone === "default" ? "default" : "outline"}
              disabled={mergeButton.disabled}
              data-ship-merge={mergeState.kind}
              onClick={mergeButton.onClick}
            />
          }
          label={mergeButton.tooltip}
        >
          {mergeButton.icon}
          <span>{mergeButton.label}</span>
        </SharedTooltipTrigger>
      ) : null}
      {deployButton !== null ? (
        <SharedTooltipTrigger
          render={
            <Button size="xs" variant="outline" data-ship-deploy onClick={deployButton.onClick} />
          }
          label={deployButton.tooltip}
        >
          {deployButton.icon}
          <span>{deployButton.label}</span>
        </SharedTooltipTrigger>
      ) : null}
      {detail !== null ? (
        <Dialog
          open={mergeOpen}
          onOpenChange={(open) => {
            if (busy) return;
            if (open) setMergeOpen(true);
            else closeMerge();
          }}
        >
          <DialogPopup className="max-w-md">
            <DialogHeader>
              <DialogTitle>
                {gt`Merge #${{ number: detail.number }} into ${{ branch: detail.baseBranch }}?`}
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-3 text-sm">
                <p className="text-muted-foreground">{detail.title}</p>
                <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1">
                  <dt className="text-muted-foreground">{gt`Branch`}</dt>
                  <dd className="font-mono text-xs">
                    {detail.headBranch} → {detail.baseBranch}
                  </dd>
                  <dt className="text-muted-foreground">{gt`Changes`}</dt>
                  <dd>
                    {gt`${{ files: detail.changedFiles }} files, +${{ added: detail.additions }} −${{ removed: detail.deletions }}`}
                  </dd>
                </dl>
                {detail.checks.length > 0 ? (
                  <ul className="flex flex-col divide-y rounded-md border">
                    {detail.checks.map((check) => (
                      <li key={check.name} className="flex items-center gap-2 px-2.5 py-1.5">
                        <PullRequestCheckStatusIcon status={check.status} />
                        <span className="min-w-0 truncate">{check.name}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {allowedMethods.length > 1 && method !== undefined ? (
                  <div className="grid gap-1">
                    <span className="text-muted-foreground">{gt`Merge as`}</span>
                    <Select
                      modal={false}
                      value={method}
                      onValueChange={(value) =>
                        setChosenMethod((value as PullRequestMergeMethod | null) ?? null)
                      }
                    >
                      <SelectTrigger aria-label={gt`Merge as`}>
                        {mergeMethodLabel(method, gt)}
                      </SelectTrigger>
                      <SelectPopup>
                        {allowedMethods.map((option) => (
                          <SelectItem key={option} value={option}>
                            {mergeMethodLabel(option, gt)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" disabled={busy} onClick={closeMerge}>
                {gt`Cancel`}
              </Button>
              <Button
                disabled={busy || mergeState.kind !== "ready"}
                data-testid="ship-merge-confirm"
                onClick={() => void perform("merge", method)}
              >
                {pendingAction === "merge" ? <Spinner className="size-3.5" /> : null}
                {gt`Merge`}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
      {deployWorkflow !== null ? deploy.dialog : null}
    </div>
  );
}

/** The Deploy dialog's state; `open` reads the workflow's inputs, then shows the form. */
function useDeployDialog({
  environmentId,
  threadId,
  projectId,
  repository,
  host,
  workflowId,
  workflowFile,
  projectName,
  unmerged,
  canMergeFirst,
  onMergeFirst,
}: {
  environmentId: EnvironmentId;
  threadId: EnvironmentThreadShell["id"];
  projectId: ProjectId;
  repository: string;
  host: string | undefined;
  workflowId: number | null;
  workflowFile: string;
  projectName: string;
  unmerged: boolean;
  canMergeFirst: boolean;
  onMergeFirst: () => void;
}) {
  const gt = useGT();
  const deploy = useAtomCommand(shipEnvironment.deploy, { reportFailure: false });
  const [remembered, setRemembered] = useLocalStorage(
    `stoke:deploy-inputs:${environmentId}:${projectId}`,
    {},
    RememberedInputs,
  );
  const [workflow, setWorkflow] = useState<RepoWorkflow | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const pending = useRef(false);
  const route = {
    threadId,
    projectId,
    repository,
    ...(host === undefined ? {} : { host }),
  };

  const load = async () => {
    if (pending.current || workflowId === null) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setWorkflow(null);
    const result = await deploy({
      environmentId,
      input: { ...route, request: { kind: "list" } },
    }).finally(() => {
      pending.current = false;
      setBusy(false);
    });
    if (result._tag === "Failure") {
      setError(
        readableFailure(
          squashAtomCommandFailure(result),
          gt`Check your GitHub Actions access and try again.`,
        ),
      );
      return;
    }
    if (result.value.kind !== "list") return;
    setBase(result.value.base);
    const found = result.value.workflows.find((candidate) => candidate.id === workflowId) ?? null;
    if (found === null) {
      setError(
        gt`${{ file: workflowFile }} can't be run by hand on ${{ branch: result.value.base }}. Pick another deploy workflow in the project's settings.`,
      );
      return;
    }
    setWorkflow(found);
    setValues(initialWorkflowInputs(found, null, remembered));
  };
  const openDialog = () => {
    setOpen(true);
    void load();
  };
  const onOpenChange = (next: boolean) => {
    if (!busy) setOpen(next);
  };

  const run = async () => {
    if (workflow === null || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const inputs = workflowInputsToSend(values);
    const result = await deploy({
      environmentId,
      input: { ...route, request: { kind: "run", workflowId: workflow.id, inputs } },
    }).finally(() => {
      pending.current = false;
      setBusy(false);
    });
    if (result._tag === "Failure") {
      const message = readableFailure(
        squashAtomCommandFailure(result),
        gt`Check your GitHub Actions access and try again.`,
      );
      setError(message);
      return;
    }
    setRemembered(inputs);
    setOpen(false);
    toastManager.add({
      type: "success",
      title: gt`Deploy started`,
      description: gt`${{ file: workflowFile }} is running on ${{ branch: base ?? "main" }}.`,
    });
  };

  const dialog = (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md" data-testid="ship-deploy-dialog">
        <DialogHeader>
          <DialogTitle>{gt`Deploy ${{ project: projectName }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-muted-foreground">
              {base === null
                ? gt`Runs ${{ file: workflowFile }} on GitHub.`
                : gt`Runs ${{ file: workflowFile }} on GitHub, on ${{ branch: base }}.`}
            </p>
            {unmerged ? (
              <div className="flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-warning-foreground">
                <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  {gt`${{ branch: base ?? "main" }} doesn't include this chat's changes yet.`}
                </span>
              </div>
            ) : null}
            {busy && workflow === null ? <p role="status">{gt`Loading the workflow…`}</p> : null}
            {workflow !== null ? (
              <RepoWorkflowFields
                workflow={workflow}
                values={values}
                onChange={(name, value) =>
                  setValues((previous) => ({ ...previous, [name]: value }))
                }
              />
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
            {gt`Cancel`}
          </Button>
          {unmerged && canMergeFirst ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                onMergeFirst();
              }}
            >
              {gt`Merge, then deploy`}
            </Button>
          ) : null}
          <Button
            disabled={busy || workflow === null || !workflowInputsComplete(workflow, values)}
            data-testid="ship-deploy-run"
            onClick={() => void run()}
          >
            {busy && workflow !== null ? <Spinner className="size-3.5" /> : null}
            {gt`Run deploy`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
  return { open: openDialog, dialog };
}
