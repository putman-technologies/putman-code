import { useAtomValue } from "@effect/atom-react";
import { playbookSyncErrorMessage } from "@t3tools/client-runtime/state/playbook";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, PlaybookWorkflow, ProjectId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill } from "../../components/StatusPill";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { playbook } from "../../state/playbook";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  DisconnectedEnvironment,
  LoadingText,
  QueryFailure,
  UnsupportedServer,
  WorkflowRow,
  runPlaybookCommand,
} from "./PlaybookComponents";
import {
  assessmentStatusTone,
  executionStatusTone,
  playbookTabWorkflows,
  servesPlaybook,
  type PlaybookListFilter,
  type PlaybookTab,
  type PlaybookWorkflowTab,
  type ReadyPlaybookLibrary,
} from "./playbookPresentation";
import { formatPlaybookTime } from "./playbookTime";

const HISTORY_PAGE = 50;
const HISTORY_MAX = 200;
const ASSESSMENTS_INPUT = { scope: "mine", limit: 50 } as const;
const LIBRARY_INPUT = {} as const;

const isWorkflowTab = (tab: PlaybookTab): tab is PlaybookWorkflowTab =>
  tab === "library" || tab === "favorites" || tab === "recent";

/**
 * The Engineering Playbook on one environment: its workflows, your favorites and recent ones, and
 * the runs and assessments you started. Starting assessments and administering the library stay on
 * desktop and web.
 */
export function PlaybookRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  const projects = useProjects();
  const [chosenEnvironmentId, setChosenEnvironmentId] = useState<EnvironmentId | null>(null);
  const [chosenProjectId, setChosenProjectId] = useState<ProjectId | null>(null);
  const [tab, setTab] = useState<PlaybookTab>("library");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE);

  // Only servers whose descriptor offers the playbook; older ones are left out of the chooser.
  const playbookEnvironments = environments.filter((candidate) =>
    servesPlaybook(candidate.serverConfig),
  );
  const environment =
    playbookEnvironments.find((candidate) => candidate.environmentId === chosenEnvironmentId) ??
    playbookEnvironments.find((candidate) => candidate.connection.phase === "connected") ??
    playbookEnvironments[0] ??
    null;
  const environmentId = environment?.environmentId ?? null;
  const connected = environment?.connection.phase === "connected";
  const environmentProjects = projects.filter(
    (candidate) => candidate.environmentId === environmentId && !candidate.isScratch,
  );
  const project =
    environmentProjects.find((candidate) => candidate.id === chosenProjectId) ??
    environmentProjects[0] ??
    null;

  const search = isWorkflowTab(tab)
    ? {
        value: query,
        onChangeText: setQuery,
        placeholder: gt`Search workflows`,
        accessibilityLabel: gt`Search the Engineering Playbook`,
        clearAccessibilityLabel: gt`Clear workflow search`,
      }
    : undefined;
  const searchInset = useSearchToolbarInset(search);

  const refresh = () => {
    if (environmentId === null || !connected) return;
    appAtomRegistry.refresh(playbook.library({ environmentId, input: LIBRARY_INPUT }));
    if (tab === "history")
      appAtomRegistry.refresh(
        playbook.history({ environmentId, input: { scope: "mine", limit: historyLimit } }),
      );
    if (tab === "assessments")
      appAtomRegistry.refresh(playbook.assessments({ environmentId, input: ASSESSMENTS_INPUT }));
  };

  const chooseEnvironment = (id: string) => {
    const next = playbookEnvironments.find((candidate) => candidate.environmentId === id);
    if (next === undefined) return;
    setChosenEnvironmentId(next.environmentId);
    setChosenProjectId(null);
    setCategory(null);
    setHistoryLimit(HISTORY_PAGE);
  };

  const openWorkflow = (workflow: PlaybookWorkflow) => {
    if (environmentId === null) return;
    navigation.navigate("SettingsPlaybookWorkflow", {
      environmentId,
      workflowId: workflow.id,
      ...(project ? { projectId: project.id } : {}),
    });
  };

  return (
    <SettingsScreen
      title={gt`Engineering Playbook`}
      search={search}
      refresh={
        connected ? { accessibilityLabel: gt`Refresh the playbook`, onPress: refresh } : undefined
      }
    >
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 p-4"
        contentContainerStyle={{
          paddingBottom:
            searchInset + (Platform.OS === "ios" ? 18 : Math.max(insets.bottom, 18) + 18),
        }}
      >
        {environment === null || environmentId === null ? (
          <NoPlaybookEnvironment environments={environments} />
        ) : (
          <>
            {playbookEnvironments.length > 1 || project ? (
              <View className="flex-row flex-wrap gap-2">
                {playbookEnvironments.length > 1 ? (
                  <ListFilterMenu
                    label={environment.label}
                    accessibilityLabel={gt`Choose an environment`}
                    actions={playbookEnvironments.map((candidate) => ({
                      id: candidate.environmentId,
                      title: candidate.label,
                      state: candidate.environmentId === environmentId ? "on" : "off",
                    }))}
                    onSelect={chooseEnvironment}
                  />
                ) : null}
                {project ? (
                  <ListFilterMenu
                    label={project.title}
                    accessibilityLabel={gt`Choose a project for new chats`}
                    actions={environmentProjects.map((candidate: EnvironmentProject) => ({
                      id: candidate.id,
                      title: candidate.title,
                      state: candidate.id === project.id ? "on" : "off",
                    }))}
                    onSelect={(id) =>
                      setChosenProjectId(
                        environmentProjects.find((candidate) => candidate.id === id)?.id ?? null,
                      )
                    }
                  />
                ) : null}
              </View>
            ) : null}
            {connected ? (
              <PlaybookLibrary
                key={environmentId}
                environmentId={environmentId}
                projectTitle={(projectId) =>
                  projects.find(
                    (candidate) =>
                      candidate.environmentId === environmentId && candidate.id === projectId,
                  )?.title ?? null
                }
                tab={tab}
                onTab={setTab}
                filter={{ query, category, showRetired }}
                onCategory={setCategory}
                onShowRetired={setShowRetired}
                historyLimit={historyLimit}
                onMoreHistory={() => setHistoryLimit(HISTORY_MAX)}
                onOpenWorkflow={openWorkflow}
              />
            ) : (
              <DisconnectedEnvironment label={environment.label} />
            )}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

/** Why no environment can show the playbook: none yet, all need updating, or none connected. */
function NoPlaybookEnvironment(props: {
  readonly environments: ReturnType<typeof useEnvironments>["environments"];
}) {
  const gt = useGT();
  const { environments } = props;
  if (environments.length === 0)
    return (
      <EmptyState
        variant="plain"
        title={gt`No environments yet`}
        detail={gt`Add an environment to open its Engineering Playbook.`}
      />
    );
  // Every server has described itself, and none offers the playbook.
  if (environments.every((environment) => environment.serverConfig !== null))
    return environments.length === 1 ? (
      <UnsupportedServer label={environments[0]!.label} />
    ) : (
      <EmptyState
        variant="plain"
        title={gt`Update your servers to use the Engineering Playbook`}
        detail={gt`Their version of PutmanCode doesn't include the Engineering Playbook yet.`}
      />
    );
  return (
    <EmptyState
      variant="plain"
      title={gt`No connected server offers the Engineering Playbook`}
      detail={gt`Connect to a server that runs a current version of PutmanCode.`}
    />
  );
}

function PlaybookLibrary(props: {
  readonly environmentId: EnvironmentId;
  readonly projectTitle: (projectId: ProjectId) => string | null;
  readonly tab: PlaybookTab;
  readonly onTab: (tab: PlaybookTab) => void;
  readonly filter: PlaybookListFilter;
  readonly onCategory: (category: string | null) => void;
  readonly onShowRetired: (show: boolean) => void;
  readonly historyLimit: number;
  readonly onMoreHistory: () => void;
  readonly onOpenWorkflow: (workflow: PlaybookWorkflow) => void;
}) {
  const gt = useGT();
  const target = { environmentId: props.environmentId, input: LIBRARY_INPUT };
  const result = useAtomValue(playbook.library(target));
  if (result._tag === "Initial") return <LoadingText label={gt`Loading the playbook…`} />;
  if (result._tag === "Failure")
    return (
      <QueryFailure
        error={Cause.squash(result.cause)}
        onRetry={() => appAtomRegistry.refresh(playbook.library(target))}
      />
    );
  const library = result.value;
  // Says the same whether or not a library exists, so a session without access learns nothing.
  if (library.state === "unavailable")
    return (
      <EmptyState
        variant="plain"
        title={gt`The Engineering Playbook isn't available`}
        detail={gt`There's no playbook on this server that this device can open.`}
      />
    );
  if (library.state === "not-configured")
    return (
      <EmptyState
        variant="plain"
        title={gt`No playbook is set up`}
        detail={gt`Set up the Engineering Playbook on desktop or web, under Settings.`}
      />
    );
  return (
    <>
      <SyncStatus environmentId={props.environmentId} library={library} />
      <SegmentedControl
        role="tab"
        size="compact"
        selected={props.tab}
        onSelect={props.onTab}
        options={[
          { value: "library", label: gt({ context: "playbook tab" })`Library` },
          { value: "favorites", label: gt({ context: "playbook tab" })`Favorites` },
          { value: "recent", label: gt({ context: "playbook tab" })`Recent` },
          { value: "history", label: gt({ context: "playbook tab" })`History` },
          { value: "assessments", label: gt({ context: "playbook tab" })`Assessments` },
        ]}
      />
      {props.tab === "history" ? (
        <HistoryList
          environmentId={props.environmentId}
          projectTitle={props.projectTitle}
          limit={props.historyLimit}
          onMore={props.onMoreHistory}
        />
      ) : props.tab === "assessments" ? (
        <AssessmentList environmentId={props.environmentId} projectTitle={props.projectTitle} />
      ) : library.revision === null ? (
        <NeverSynced environmentId={props.environmentId} library={library} />
      ) : (
        <WorkflowList
          library={library}
          tab={props.tab}
          filter={props.filter}
          onCategory={props.onCategory}
          onShowRetired={props.onShowRetired}
          onOpen={props.onOpenWorkflow}
        />
      )}
    </>
  );
}

/** Sync is an ordinary operation, and the server still decides who may run it. */
function useSync(environmentId: EnvironmentId, library: ReadyPlaybookLibrary) {
  const gt = useGT();
  const m = useMessages();
  const permitted = useAtomValue(playbook.sync.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  return {
    allowed: permitted && (library.access.admin || library.access.canRun),
    running: pending || library.sync.running,
    sync: async () => {
      setPending(true);
      await runPlaybookCommand(
        playbook.sync,
        { environmentId, input: {} },
        gt`Couldn't sync the playbook`,
        m,
      );
      setPending(false);
    },
  };
}

function SyncFailure(props: { readonly library: ReadyPlaybookLibrary }) {
  const gt = useGT();
  const m = useMessages();
  const failure = props.library.sync.lastError;
  if (failure === null) return null;
  return (
    <Notice
      tone="danger"
      icon="exclamationmark.triangle"
      message={gt`The last sync failed: ${{ reason: playbookSyncErrorMessage(failure.code, m) }}`}
    />
  );
}

/** The synced revision and a Sync action. Before the first sync, `NeverSynced` says so instead. */
function SyncStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly library: ReadyPlaybookLibrary;
}) {
  const gt = useGT();
  const { revision, sync } = props.library;
  const syncer = useSync(props.environmentId, props.library);
  if (revision === null) return null;
  const syncedAt = sync.lastSuccessAt ?? revision.syncedAt;
  return (
    <View className="gap-2 rounded-2xl bg-grouped-card p-3">
      <View className="flex-row items-center gap-3">
        <View className="min-w-0 flex-1 gap-0.5">
          <AppText className="font-t3-medium text-foreground" numberOfLines={1}>
            {gt`${{ catalog: revision.catalogName }} v${{ version: revision.catalogVersion }}`}
          </AppText>
          <AppText textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
            {gt`${{ workflows: String(props.library.workflows.length) }} workflows · ${{ commit: revision.commit.slice(0, 7) }}`}
          </AppText>
          <AppText textRole="footnote" className="text-foreground-muted">
            {gt`Synced ${{ time: formatPlaybookTime(syncedAt) }}`}
          </AppText>
        </View>
        {syncer.allowed ? (
          <Button
            tone="secondary"
            size="compact"
            icon="arrow.triangle.2.circlepath"
            label={syncer.running ? gt`Syncing…` : gt`Sync`}
            loading={syncer.running}
            disabled={syncer.running}
            onPress={() => void syncer.sync()}
          />
        ) : null}
      </View>
      <SyncFailure library={props.library} />
    </View>
  );
}

function NeverSynced(props: {
  readonly environmentId: EnvironmentId;
  readonly library: ReadyPlaybookLibrary;
}) {
  const gt = useGT();
  const syncer = useSync(props.environmentId, props.library);
  return (
    <>
      <SyncFailure library={props.library} />
      <EmptyState
        variant="plain"
        title={syncer.running ? gt`Syncing the playbook…` : gt`The playbook hasn't been synced`}
        detail={
          syncer.allowed
            ? gt`Sync to read its workflows from the playbook repository.`
            : gt`An administrator needs to sync it from desktop or web first.`
        }
        {...(syncer.allowed && !syncer.running
          ? { actionLabel: gt`Sync now`, onAction: () => void syncer.sync() }
          : {})}
      />
    </>
  );
}

function WorkflowList(props: {
  readonly library: ReadyPlaybookLibrary;
  readonly tab: PlaybookWorkflowTab;
  readonly filter: PlaybookListFilter;
  readonly onCategory: (category: string | null) => void;
  readonly onShowRetired: (show: boolean) => void;
  readonly onOpen: (workflow: PlaybookWorkflow) => void;
}) {
  const gt = useGT();
  const { filter, library } = props;
  const workflows = playbookTabWorkflows(library, props.tab, filter);
  const filtered = filter.query.trim() !== "" || filter.category !== null;
  const empty = filtered
    ? {
        title: gt`No workflows match`,
        detail: gt`Try other words, or another category.`,
      }
    : props.tab === "library"
      ? {
          title: gt`No workflows to show`,
          detail:
            library.workflows.length === 0
              ? gt`This playbook has no workflows yet.`
              : gt`Every workflow here is retired. Turn on Show retired to see them.`,
        }
      : props.tab === "favorites"
        ? {
            title: gt`No favorites yet`,
            detail: gt`Open a workflow and tap its star to keep it here.`,
          }
        : {
            title: gt`Nothing used yet`,
            detail: gt`Workflows you put into a chat show up here.`,
          };
  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-2"
      >
        <Chip
          size="small"
          label={gt({ context: "all playbook categories" })`All`}
          selected={filter.category === null}
          onPress={() => props.onCategory(null)}
        />
        {library.categories.map((category) => (
          <Chip
            key={category.id}
            size="small"
            label={category.title}
            selected={filter.category === category.id}
            onPress={() => props.onCategory(filter.category === category.id ? null : category.id)}
          />
        ))}
        {props.tab === "library" ? (
          <Chip
            size="small"
            icon="archivebox"
            label={gt`Show retired`}
            selected={filter.showRetired}
            onPress={() => props.onShowRetired(!filter.showRetired)}
          />
        ) : null}
      </ScrollView>
      {workflows.length === 0 ? (
        <EmptyState variant="plain" title={empty.title} detail={empty.detail} />
      ) : (
        <ListSection>
          {workflows.map((workflow) => (
            <WorkflowRow
              key={workflow.id}
              workflow={workflow}
              onPress={() => props.onOpen(workflow)}
            />
          ))}
        </ListSection>
      )}
    </>
  );
}

function HistoryList(props: {
  readonly environmentId: EnvironmentId;
  readonly projectTitle: (projectId: ProjectId) => string | null;
  readonly limit: number;
  readonly onMore: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const target = {
    environmentId: props.environmentId,
    input: { scope: "mine", limit: props.limit } as const,
  };
  const result = useAtomValue(playbook.history(target));
  const note = (
    <AppText textRole="footnote" className="px-1 text-foreground-muted">
      {gt`Turning findings into issues and starting assessments are on desktop and web.`}
    </AppText>
  );
  if (result._tag === "Initial") return <LoadingText label={gt`Loading your runs…`} />;
  if (result._tag === "Failure")
    return (
      <QueryFailure
        error={Cause.squash(result.cause)}
        onRetry={() => appAtomRegistry.refresh(playbook.history(target))}
      />
    );
  const { executions, hasMore } = result.value;
  if (executions.length === 0)
    return (
      <>
        <EmptyState
          variant="plain"
          title={gt`No runs yet`}
          detail={gt`Workflows you use in a chat, and the runs of your assessments, show up here.`}
        />
        {note}
      </>
    );
  return (
    <>
      <ListSection>
        {executions.map((execution) => (
          <ListRow
            key={execution.executionId}
            label={execution.workflowTitle}
            description={gt`${{ id: execution.workflowId }} · v${{ version: execution.workflowVersion }} · ${{ project: props.projectTitle(execution.projectId) ?? gt`Unknown project` }}`}
            detail={formatPlaybookTime(execution.createdAt)}
            meta={<StatusPill size="compact" {...executionStatusTone(execution.status, m)} />}
            onPress={() =>
              navigation.navigate("SettingsPlaybookRun", {
                environmentId: props.environmentId,
                executionId: execution.executionId,
              })
            }
          />
        ))}
      </ListSection>
      {hasMore && props.limit < HISTORY_MAX ? (
        <Button tone="secondary" label={gt`Show more`} onPress={props.onMore} />
      ) : null}
      {note}
    </>
  );
}

function AssessmentList(props: {
  readonly environmentId: EnvironmentId;
  readonly projectTitle: (projectId: ProjectId) => string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const target = { environmentId: props.environmentId, input: ASSESSMENTS_INPUT };
  const result = useAtomValue(playbook.assessments(target));
  const note = (
    <AppText textRole="footnote" className="px-1 text-foreground-muted">
      {gt`Start new assessments from desktop or web. You can follow, continue and cancel yours here.`}
    </AppText>
  );
  if (result._tag === "Initial") return <LoadingText label={gt`Loading your assessments…`} />;
  if (result._tag === "Failure")
    return (
      <QueryFailure
        error={Cause.squash(result.cause)}
        onRetry={() => appAtomRegistry.refresh(playbook.assessments(target))}
      />
    );
  const { assessments } = result.value;
  if (assessments.length === 0)
    return (
      <>
        <EmptyState
          variant="plain"
          title={gt`No assessments yet`}
          detail={gt`Assessments run a suite's workflows as separate threads and combine their findings.`}
        />
        {note}
      </>
    );
  return (
    <>
      <ListSection>
        {assessments.map((assessment) => (
          <ListRow
            key={assessment.assessmentId}
            label={assessment.title}
            description={gt`${{ done: String(assessment.completed) }} of ${{ total: String(assessment.total) }} done · ${{ project: props.projectTitle(assessment.projectId) ?? gt`Unknown project` }}`}
            detail={formatPlaybookTime(assessment.createdAt)}
            meta={<StatusPill size="compact" {...assessmentStatusTone(assessment.status, m)} />}
            onPress={() =>
              navigation.navigate("SettingsPlaybookAssessment", {
                environmentId: props.environmentId,
                assessmentId: assessment.assessmentId,
              })
            }
          />
        ))}
      </ListSection>
      {note}
    </>
  );
}
