import { useAtomValue } from "@effect/atom-react";
import {
  playbookErrorMessage,
  playbookSyncErrorMessage,
} from "@t3tools/client-runtime/state/playbook";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type PlaybookHistoryScope,
  type PlaybookLibrary,
  type PlaybookWorkflow,
  type PlaybookWorkflowDetail,
  type PlaybookWorkflowStatus,
  type ProjectId,
} from "@t3tools/contracts";
import { filterPlaybookWorkflows, PLAYBOOK_DEFAULT_STATUSES } from "@t3tools/shared/playbook";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BookOpenIcon,
  ListFilterIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { playbook, usePlaybookLibrary } from "~/state/playbook";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  PlaybookAssessmentDialog,
  type PlaybookAssessmentSourceDraft,
} from "./PlaybookAssessmentDialog";
import {
  PlaybookAssessmentDetailView,
  PlaybookAssessmentList,
  PlaybookListSkeleton,
  PlaybookQueryError,
} from "./PlaybookAssessments";
import {
  PLAYBOOK_STATUS_ORDER,
  PlaybookKindBadge,
  PlaybookModeBadge,
  PlaybookStatusBadge,
  usePlaybookStatusLabel,
} from "./PlaybookBadges";
import { PlaybookHistory } from "./PlaybookHistory";
import { PlaybookPreview } from "./PlaybookPreview";
import {
  PlaybookProjectRepository,
  PlaybookProjectSelect,
  usePlaybookProjects,
} from "./PlaybookProjectPicker";
import {
  type PlaybookProposalAction,
  PlaybookProposeDialog,
  PlaybookProposeMenu,
} from "./PlaybookProposeDialog";
import { openPlaybookRun } from "./playbookRunStore";

type Tab = "library" | "favorites" | "recent" | "history" | "assessments";
type ReadyLibrary = Extract<PlaybookLibrary, { readonly state: "ready" }>;

const TABS: ReadonlyArray<Tab> = ["library", "favorites", "recent", "history", "assessments"];

export default function PlaybookPage() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const readable = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const choices = environments.filter((environment) => readable.has(environment.environmentId));
  const [chosenEnvironmentId, setChosenEnvironmentId] = useState<EnvironmentId | null>(null);
  const environment =
    choices.find((candidate) => candidate.environmentId === chosenEnvironmentId) ??
    choices.find((candidate) => candidate.environmentId === primaryEnvironmentId) ??
    choices[0] ??
    null;

  return (
    <SidebarInset aria-label={gt`Engineering Playbook`} className="h-dvh min-w-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <BookOpenIcon className="size-4" />
        <h1 className="text-sm font-semibold">{gt`Engineering Playbook`}</h1>
      </WorkspacePageHeader>
      {environment === null ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{gt`No environment to read a playbook from`}</EmptyTitle>
            <EmptyDescription>
              {gt`Connect to a PutmanCode server that has an Engineering Playbook set up.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <PlaybookEnvironment
          key={environment.environmentId}
          environmentId={environment.environmentId}
          connected={environment.connection.phase === "connected"}
          environmentChoices={choices.map((choice) => ({
            id: choice.environmentId,
            label: choice.label,
          }))}
          onEnvironmentChange={setChosenEnvironmentId}
        />
      )}
    </SidebarInset>
  );
}

function PlaybookEnvironment({
  environmentId,
  connected,
  environmentChoices,
  onEnvironmentChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly environmentChoices: ReadonlyArray<{
    readonly id: EnvironmentId;
    readonly label: string;
  }>;
  readonly onEnvironmentChange: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const library = usePlaybookLibrary(environmentId);
  const sync = useAtomCommand(playbook.sync, { reportFailure: false });
  const canSync = useAtomValue(playbook.sync.permissionAtom(environmentId));
  const projects = usePlaybookProjects(environmentId);
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const project = projects.find((candidate) => candidate.id === projectId) ?? projects[0] ?? null;
  const [syncing, setSyncing] = useState(false);
  const labels = new Map(environmentChoices.map((choice) => [choice.id, choice.label]));

  const runSync = async () => {
    setSyncing(true);
    const result = await sync({ environmentId, input: {} });
    setSyncing(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        toastManager.add({
          type: "error",
          title: gt`The playbook didn't sync`,
          description: playbookErrorMessage(squashAtomCommandFailure(result), m),
        });
      return;
    }
    const error = result.value.lastError;
    if (error !== null && error.at === result.value.lastAttemptAt)
      toastManager.add({
        type: "error",
        title: gt`The playbook didn't sync`,
        description: playbookSyncErrorMessage(error.code, m),
      });
  };

  const data = library.data;
  const ready = data?.state === "ready" ? data : null;
  const syncRunning = syncing || ready?.sync.running === true;

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      {environmentChoices.length > 1 ? (
        <Select
          value={environmentId}
          onValueChange={(next) => {
            if (next !== null) onEnvironmentChange(next);
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={gt`Environment`}>
            <SelectValue>
              {(value: EnvironmentId) => labels.get(value) ?? gt`Environment`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {environmentChoices.map((choice) => (
              <SelectItem key={choice.id} hideIndicator value={choice.id}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {projects.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <PlaybookProjectSelect
            projects={projects}
            value={project?.id ?? null}
            onChange={setProjectId}
          />
          {project ? <PlaybookProjectRepository project={project} /> : null}
        </div>
      ) : null}
      {ready !== null ? (
        <div className="ms-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {ready.revision !== null ? (
            <span>
              <T>
                <Var>{ready.revision.repository}</Var>@
                <Var>{ready.revision.commit.slice(0, 12)}</Var> · synced{" "}
                <Var>
                  {formatDateTimeTimestamp(
                    ready.sync.lastSuccessAt ?? ready.revision.syncedAt,
                    timestampFormat,
                  )}
                </Var>
              </T>
            </span>
          ) : null}
          {canSync ? (
            <Button
              size="xs"
              variant="outline"
              disabled={syncRunning || !connected}
              onClick={() => void runSync()}
            >
              <RefreshCwIcon aria-hidden />
              {syncRunning ? gt`Syncing…` : gt`Sync`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  let body;
  if (data === null) {
    body =
      library.error !== null ? (
        connected ? (
          <PlaybookQueryError failure={library.failure} onRetry={library.refresh} />
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{gt`This environment is offline`}</EmptyTitle>
              <EmptyDescription>
                {gt`The playbook is read from the server when you open it. Reconnect to see it.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      ) : (
        <PlaybookListSkeleton />
      );
  } else if (data.state === "unavailable") {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{gt`The Engineering Playbook isn't available here`}</EmptyTitle>
          <EmptyDescription>
            {gt`Ask an administrator of this server if you need access.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (data.state === "not-configured") {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{gt`No playbook is set up on this server`}</EmptyTitle>
          <EmptyDescription>
            {data.access.admin
              ? gt`Choose the private GitHub repository that holds the playbook. The server reads it with its own GitHub credential.`
              : gt`Ask an administrator of this server to set one up.`}
          </EmptyDescription>
          {data.access.admin ? (
            <div className="mt-4 flex justify-center">
              <Button size="sm" onClick={() => void navigate({ to: "/settings/playbook" })}>
                <SettingsIcon aria-hidden />
                {gt`Open playbook settings`}
              </Button>
            </div>
          ) : null}
        </EmptyHeader>
      </Empty>
    );
  } else if (data.revision === null) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{gt`The playbook hasn't been synced yet`}</EmptyTitle>
          <EmptyDescription>
            {data.sync.lastError !== null
              ? playbookSyncErrorMessage(data.sync.lastError.code, m)
              : gt`Sync to read the catalog and prompts from the repository.`}
          </EmptyDescription>
          {canSync ? (
            <div className="mt-4 flex justify-center">
              <Button size="sm" disabled={syncRunning || !connected} onClick={() => void runSync()}>
                <RefreshCwIcon aria-hidden />
                {syncRunning ? gt`Syncing…` : gt`Sync now`}
              </Button>
            </div>
          ) : null}
        </EmptyHeader>
      </Empty>
    );
  } else {
    body = (
      <ReadyPlaybook
        environmentId={environmentId}
        library={data}
        revision={data.revision}
        projectId={project?.id ?? null}
      />
    );
  }

  return (
    <>
      {toolbar}
      {ready !== null && ready.sync.lastError !== null && ready.revision !== null ? (
        <p
          role="status"
          className="border-b border-border px-3 py-2 text-xs text-warning-foreground"
        >
          <T>
            The last sync failed:{" "}
            <Var>{playbookSyncErrorMessage(ready.sync.lastError.code, m)}</Var> You're seeing the
            version synced{" "}
            <Var>{formatDateTimeTimestamp(ready.revision.syncedAt, timestampFormat)}</Var>.
          </T>
        </p>
      ) : null}
      {!connected && data !== null ? (
        <p
          role="status"
          className="border-b border-border px-3 py-2 text-xs text-warning-foreground"
        >
          {gt`This environment is offline. What you see may be out of date, and runs can't start.`}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
    </>
  );
}

function ReadyPlaybook({
  environmentId,
  library,
  revision,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly library: ReadyLibrary;
  readonly revision: NonNullable<ReadyLibrary["revision"]>;
  readonly projectId: ProjectId | null;
}) {
  const gt = useGT();
  const [tab, setTab] = useState<Tab>("library");
  const [scope, setScope] = useState<PlaybookHistoryScope>("mine");
  const [openAssessmentId, setOpenAssessmentId] = useState<string | null>(null);
  const [assessmentSource, setAssessmentSource] = useState<PlaybookAssessmentSourceDraft | null>(
    null,
  );
  const [proposal, setProposal] = useState<{
    readonly action: PlaybookProposalAction;
    readonly workflow: PlaybookWorkflow | null;
    readonly detail: PlaybookWorkflowDetail | null;
  } | null>(null);
  const tabLabel = (value: Tab) =>
    value === "library"
      ? gt({ context: "playbook tab" })`Library`
      : value === "favorites"
        ? gt({ context: "playbook tab" })`Favorites`
        : value === "recent"
          ? gt({ context: "playbook tab" })`Recent`
          : value === "history"
            ? gt({ context: "playbook tab" })`History`
            : gt({ context: "playbook tab" })`Assessments`;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <ToggleGroup
          aria-label={gt`Playbook view`}
          variant="segmented"
          value={[tab]}
          onValueChange={(next) => {
            const value = TABS.find((candidate) => candidate === next[0]);
            if (value !== undefined) {
              setTab(value);
              setOpenAssessmentId(null);
            }
          }}
        >
          {TABS.map((value) => (
            <Toggle key={value} value={value}>
              {tabLabel(value)}
            </Toggle>
          ))}
        </ToggleGroup>
        {library.access.admin && (tab === "history" || tab === "assessments") ? (
          <ToggleGroup
            aria-label={gt`Whose runs`}
            variant="segmented"
            value={[scope]}
            onValueChange={(next) => {
              if (next[0] === "mine" || next[0] === "all") setScope(next[0]);
            }}
          >
            <Toggle value="mine">{gt`Mine`}</Toggle>
            <Toggle value="all">{gt`Everyone's`}</Toggle>
          </ToggleGroup>
        ) : null}
        {library.access.canPropose && tab === "library" ? (
          <div className="ms-auto">
            <PlaybookProposeMenu
              workflow={null}
              onChoose={(action) => setProposal({ action, workflow: null, detail: null })}
            />
          </div>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
        {tab === "history" ? (
          <PlaybookHistory key={scope} environmentId={environmentId} scope={scope} />
        ) : tab === "assessments" ? (
          openAssessmentId !== null ? (
            <PlaybookAssessmentDetailView
              environmentId={environmentId}
              assessmentId={openAssessmentId}
              workflows={library.workflows}
              onBack={() => setOpenAssessmentId(null)}
            />
          ) : (
            <PlaybookAssessmentList
              environmentId={environmentId}
              scope={scope}
              onOpen={setOpenAssessmentId}
            />
          )
        ) : (
          <PlaybookLibraryView
            key={tab}
            mode={tab}
            environmentId={environmentId}
            library={library}
            projectId={projectId}
            onRunAssessment={setAssessmentSource}
            onPropose={(action, workflow, detail) => setProposal({ action, workflow, detail })}
          />
        )}
      </div>
      {assessmentSource !== null ? (
        <PlaybookAssessmentDialog
          environmentId={environmentId}
          source={assessmentSource}
          workflows={library.workflows}
          access={library.access}
          revision={revision}
          defaultProjectId={projectId}
          onClose={() => setAssessmentSource(null)}
          onStarted={(assessmentId) => {
            setAssessmentSource(null);
            setTab("assessments");
            setOpenAssessmentId(assessmentId);
          }}
        />
      ) : null}
      {proposal !== null ? (
        <PlaybookProposeDialog
          environmentId={environmentId}
          action={proposal.action}
          workflow={proposal.workflow}
          markdown={proposal.detail?.markdown ?? null}
          categories={library.categories}
          workflows={library.workflows}
          onClose={() => setProposal(null)}
        />
      ) : null}
    </>
  );
}

function PlaybookLibraryView({
  mode,
  environmentId,
  library,
  projectId,
  onRunAssessment,
  onPropose,
}: {
  readonly mode: "library" | "favorites" | "recent";
  readonly environmentId: EnvironmentId;
  readonly library: ReadyLibrary;
  readonly projectId: ProjectId | null;
  readonly onRunAssessment: (source: PlaybookAssessmentSourceDraft) => void;
  readonly onPropose: (
    action: PlaybookProposalAction,
    workflow: PlaybookWorkflow,
    detail: PlaybookWorkflowDetail | null,
  ) => void;
}) {
  const gt = useGT();
  const statusLabel = usePlaybookStatusLabel();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [statuses, setStatuses] =
    useState<ReadonlySet<PlaybookWorkflowStatus>>(PLAYBOOK_DEFAULT_STATUSES);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const favorites = new Set(library.favorites);
  const recentOrder = new Map(library.recent.map((use, index) => [use.workflowId, index]));
  const scoped =
    mode === "favorites"
      ? library.workflows.filter((workflow) => favorites.has(workflow.id))
      : mode === "recent"
        ? library.workflows
            .filter((workflow) => recentOrder.has(workflow.id))
            .toSorted((a, b) => recentOrder.get(a.id)! - recentOrder.get(b.id)!)
        : library.workflows;
  const shown = filterPlaybookWorkflows(scoped, { query, category, statuses });
  const selected =
    shown.find((workflow) => workflow.id === selectedId) ??
    library.workflows.find((workflow) => workflow.id === selectedId) ??
    null;
  const categoryTitles = new Map(library.categories.map((entry) => [entry.id, entry.title]));
  const checkedIds = library.workflows
    .filter((workflow) => checked.has(workflow.id) && workflow.kind === "workflow")
    .map((workflow) => workflow.id);

  const toggleChecked = (id: string, on: boolean) => {
    const next = new Set(checked);
    if (on) next.add(id);
    else next.delete(id);
    setChecked(next);
  };

  return (
    <div className="flex min-h-full flex-col md:flex-row">
      <div
        className={
          selected === null
            ? "flex min-w-0 flex-1 flex-col md:max-w-md md:border-e md:border-border"
            : "hidden min-w-0 flex-1 flex-col md:flex md:max-w-md md:border-e md:border-border"
        }
      >
        <div className="grid gap-2 border-b border-border p-3">
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              size="sm"
              type="search"
              maxLength={200}
              aria-label={gt`Search workflows`}
              placeholder={gt`Search workflows`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </InputGroup>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={category} onValueChange={(next) => setCategory(next)}>
              <SelectTrigger size="sm" className="w-full sm:w-48" aria-label={gt`Category`}>
                <SelectValue>
                  {(value: string | null) =>
                    value === null ? gt`All categories` : (categoryTitles.get(value) ?? value)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                <SelectItem hideIndicator value={null}>
                  {gt`All categories`}
                </SelectItem>
                {library.categories.map((entry) => (
                  <SelectItem key={entry.id} hideIndicator value={entry.id}>
                    {entry.title} ({entry.count})
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Menu>
              <MenuTrigger render={<Button size="sm" variant="outline" />}>
                <ListFilterIcon aria-hidden />
                {gt`Status`}
              </MenuTrigger>
              <MenuPopup align="start">
                {PLAYBOOK_STATUS_ORDER.map((status) => (
                  <MenuCheckboxItem
                    key={status}
                    checked={statuses.has(status)}
                    onCheckedChange={(on) => {
                      const next = new Set(statuses);
                      if (on) next.add(status);
                      else next.delete(status);
                      setStatuses(next);
                    }}
                  >
                    {statusLabel(status)}
                  </MenuCheckboxItem>
                ))}
              </MenuPopup>
            </Menu>
            {checkedIds.length > 0 ? (
              <Button
                size="sm"
                disabled={checkedIds.length < 2 || checkedIds.length > 25}
                onClick={() => onRunAssessment({ kind: "selection", workflowIds: checkedIds })}
              >
                <UsersIcon aria-hidden />
                <T>
                  Run as assessment (<Var>{checkedIds.length}</Var>)
                </T>
              </Button>
            ) : null}
          </div>
          {checkedIds.length === 1 ? (
            <p className="text-xs text-muted-foreground">
              {gt`Select at least two workflows to run them as an assessment.`}
            </p>
          ) : checkedIds.length > 25 ? (
            <p className="text-xs text-warning-foreground">
              {gt`An assessment runs at most 25 workflows.`}
            </p>
          ) : null}
        </div>
        {shown.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {mode === "favorites"
                  ? gt`No favorites yet`
                  : mode === "recent"
                    ? gt`Nothing used recently`
                    : gt`No workflows match`}
              </EmptyTitle>
              <EmptyDescription>
                {mode === "favorites"
                  ? gt`Star a workflow in its preview to keep it here.`
                  : mode === "recent"
                    ? gt`Workflows you run show here.`
                    : gt`Change the search or the filters.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="divide-y">
            {shown.map((workflow) => (
              <li
                key={workflow.id}
                className={
                  workflow.id === selected?.id
                    ? "flex items-start gap-2 bg-accent/50 px-3 py-2"
                    : "flex items-start gap-2 px-3 py-2 hover:bg-accent/30"
                }
              >
                {workflow.kind === "workflow" ? (
                  <Checkbox
                    className="mt-1"
                    aria-label={gt`Select ${{ title: workflow.title }} for an assessment`}
                    checked={checked.has(workflow.id)}
                    onCheckedChange={(on) => toggleChecked(workflow.id, on === true)}
                  />
                ) : (
                  <span aria-hidden className="size-4 shrink-0" />
                )}
                <button
                  type="button"
                  className="grid min-w-0 flex-1 gap-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  aria-current={workflow.id === selected?.id ? "true" : undefined}
                  onClick={() => setSelectedId(workflow.id)}
                >
                  <span className="truncate text-sm font-medium">{workflow.title}</span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">
                      {workflow.id} · v{workflow.version}
                    </span>
                    <PlaybookStatusBadge status={workflow.status} />
                    <PlaybookKindBadge kind={workflow.kind} />
                    <PlaybookModeBadge mode={workflow.mode} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className={selected === null ? "hidden min-w-0 flex-1 md:block" : "min-w-0 flex-1"}>
        {selected === null ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{gt`Choose a workflow`}</EmptyTitle>
              <EmptyDescription>
                {gt`Its prompt shows here as plain text before anything runs.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <div className="border-b border-border p-2 md:hidden">
              <Button size="xs" variant="ghost" onClick={() => setSelectedId(null)}>
                {gt`All workflows`}
              </Button>
            </div>
            <PlaybookPreview
              key={selected.id}
              environmentId={environmentId}
              workflow={selected}
              workflows={library.workflows}
              access={library.access}
              favorite={favorites.has(selected.id)}
              onRun={() =>
                openPlaybookRun({
                  environmentId,
                  workflowId: selected.id,
                  projectId,
                  current: null,
                })
              }
              onRunAssessment={() => onRunAssessment({ kind: "suite", suite: selected })}
              onPropose={(action, detail) => onPropose(action, selected, detail)}
            />
          </>
        )}
      </div>
    </div>
  );
}
