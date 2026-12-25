import { useAtomValue } from "@effect/atom-react";
import {
  PLAYBOOK_LIMITS,
  type EnvironmentId,
  type PlaybookWorkflowDetail,
  type ProjectId,
} from "@t3tools/contracts";
import {
  canRunPlaybookWorkflow,
  composePlaybookPrompt,
  extractPromptParameters,
} from "@t3tools/shared/playbook";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects } from "../../state/entities";
import { playbook } from "../../state/playbook";
import {
  createNewTaskDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  DisconnectedEnvironment,
  LoadingText,
  QueryFailure,
  SectionTitle,
  UnsupportedServer,
  WorkflowBadges,
  runPlaybookCommand,
  useConnectedEnvironment,
} from "./PlaybookComponents";
import type { ReadyPlaybookLibrary } from "./playbookPresentation";

const LIBRARY_INPUT = {} as const;
/** Lines of the workflow file and the composed prompt shown before "Show all". */
const COLLAPSED_LINES = 14;

type Params = StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly workflowId: string;
  /** The project chosen in the library, for "Use in new chat". */
  readonly projectId?: ProjectId;
}>;

export function PlaybookWorkflowRouteScreen({ route }: Params) {
  const gt = useGT();
  const { environment, connected, unsupported } = useConnectedEnvironment(
    route.params.environmentId,
  );
  if (unsupported || !connected)
    return (
      <SettingsScreen title={gt`Workflow`}>
        {unsupported ? (
          <UnsupportedServer label={environment?.label ?? null} />
        ) : (
          <DisconnectedEnvironment label={environment?.label ?? null} />
        )}
      </SettingsScreen>
    );
  return (
    <WorkflowScreen
      key={route.params.workflowId}
      environmentId={route.params.environmentId}
      workflowId={route.params.workflowId}
      initialProjectId={route.params.projectId ?? null}
    />
  );
}

function WorkflowScreen(props: {
  readonly environmentId: EnvironmentId;
  readonly workflowId: string;
  readonly initialProjectId: ProjectId | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const target = { environmentId: props.environmentId, input: { workflowId: props.workflowId } };
  const result = useAtomValue(playbook.workflow(target));
  const libraryResult = useAtomValue(
    playbook.library({ environmentId: props.environmentId, input: LIBRARY_INPUT }),
  );
  const library =
    libraryResult._tag === "Success" && libraryResult.value.state === "ready"
      ? libraryResult.value
      : null;
  const favorite = library?.favorites.includes(props.workflowId) ?? false;
  const [favoritePending, setFavoritePending] = useState(false);
  const toggleFavorite = async () => {
    setFavoritePending(true);
    await runPlaybookCommand(
      playbook.setFavorite,
      {
        environmentId: props.environmentId,
        input: { workflowId: props.workflowId, favorite: !favorite },
      },
      gt`Couldn't update your favorites`,
      m,
    );
    setFavoritePending(false);
  };
  const actions: AppBarAction[] | undefined =
    library && result._tag === "Success"
      ? [
          {
            accessibilityLabel: favorite ? gt`Remove from favorites` : gt`Add to favorites`,
            icon: favorite ? "star.fill" : "star",
            selected: favorite,
            loading: favoritePending,
            disabled: favoritePending,
            onPress: () => void toggleFavorite(),
          },
        ]
      : undefined;
  return (
    <SettingsScreen title={gt`Workflow`} actions={actions}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 p-4"
        contentContainerStyle={{
          paddingBottom: Platform.OS === "ios" ? 18 : Math.max(insets.bottom, 18) + 18,
        }}
      >
        {result._tag === "Initial" ? (
          <LoadingText label={gt`Loading the workflow…`} />
        ) : result._tag === "Failure" ? (
          <QueryFailure
            error={Cause.squash(result.cause)}
            onRetry={() => appAtomRegistry.refresh(playbook.workflow(target))}
          />
        ) : (
          <WorkflowBody
            environmentId={props.environmentId}
            detail={result.value}
            library={library}
            libraryLoading={libraryResult._tag === "Initial"}
            initialProjectId={props.initialProjectId}
          />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function WorkflowBody(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: PlaybookWorkflowDetail;
  readonly library: ReadyPlaybookLibrary | null;
  readonly libraryLoading: boolean;
  readonly initialProjectId: ProjectId | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { workflow } = props.detail;
  const category = props.library?.categories.find((entry) => entry.id === workflow.category);
  const openWorkflow = (workflowId: string) =>
    navigation.dispatch(
      StackActions.push("SettingsPlaybookWorkflow", {
        environmentId: props.environmentId,
        workflowId,
        ...(props.initialProjectId ? { projectId: props.initialProjectId } : {}),
      }),
    );
  return (
    <>
      <View className="gap-2 rounded-2xl bg-grouped-card p-4">
        <AppText textRole="headline" selectable className="font-t3-bold text-foreground">
          {workflow.title}
        </AppText>
        <AppText textRole="footnote" selectable className="text-foreground-muted">
          {gt`${{ id: workflow.id }} · v${{ version: workflow.version }} · ${{ category: category?.title ?? workflow.category }}`}
        </AppText>
        <WorkflowBadges workflow={workflow} />
        <AppText textRole="footnote" className="text-foreground-muted">
          {workflow.mode === "read-write"
            ? gt`May ask the agent to change files.`
            : gt`Asks the agent to read and report only.`}
        </AppText>
        {workflow.description.length > 0 ? (
          <AppText selectable className="text-foreground">
            {workflow.description}
          </AppText>
        ) : null}
      </View>
      {workflow.status === "draft" || workflow.status === "draft-review" ? (
        <Notice
          icon="exclamationmark.triangle"
          message={
            workflow.status === "draft-review"
              ? gt`In review: a maintainer hasn't approved this workflow yet. Read it before you send it.`
              : gt`Draft: this workflow hasn't been reviewed. Read it before you send it.`
          }
        />
      ) : null}
      {workflow.replacedBy ? (
        <ListSection>
          <ListRow
            icon="arrow.right.circle"
            label={gt`Replaced by ${{ id: workflow.replacedBy }}`}
            onPress={() => openWorkflow(workflow.replacedBy!)}
          />
        </ListSection>
      ) : null}
      <UseInNewChat
        environmentId={props.environmentId}
        detail={props.detail}
        library={props.library}
        libraryLoading={props.libraryLoading}
        initialProjectId={props.initialProjectId}
      />
      {workflow.suite ? (
        <SuitePhases suite={workflow.suite} library={props.library} onOpenWorkflow={openWorkflow} />
      ) : null}
      <PlainTextBlock title={gt`Workflow file`} text={props.detail.markdown} />
    </>
  );
}

/** Text from the playbook shown exactly as written: never parsed as Markdown or markup. */
function PlainTextBlock(props: { readonly title: string; readonly text: string }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const long = props.text.split("\n").length > COLLAPSED_LINES || props.text.length > 1_200;
  return (
    <View className="gap-2">
      <SectionTitle title={props.title} />
      <View className="gap-2 rounded-2xl bg-grouped-card p-3">
        <AppText
          selectable
          className="font-mono text-xs leading-snug text-foreground"
          {...(expanded || !long ? {} : { numberOfLines: COLLAPSED_LINES })}
        >
          {props.text}
        </AppText>
        {long ? (
          <Button
            tone="text"
            size="compact"
            label={expanded ? gt`Show less` : gt`Show all`}
            onPress={() => setExpanded(!expanded)}
          />
        ) : null}
      </View>
    </View>
  );
}

function SuitePhases(props: {
  readonly suite: NonNullable<PlaybookWorkflowDetail["workflow"]["suite"]>;
  readonly library: ReadyPlaybookLibrary | null;
  readonly onOpenWorkflow: (workflowId: string) => void;
}) {
  const gt = useGT();
  const titleOf = (phaseId: string) =>
    props.suite.phases.find((phase) => phase.id === phaseId)?.title ?? phaseId;
  return (
    <View className="gap-4">
      <SectionTitle title={gt`Suite phases`} />
      {props.suite.phases.map((phase, index) => (
        <ListSection
          key={phase.id}
          title={gt`${{ number: String(index + 1) }}. ${{ phase: phase.title }}`}
          footer={[
            phase.execution === "parallel-allowed"
              ? gt`Its workflows may run at the same time.`
              : gt`Its workflows run one after another.`,
            phase.dependsOn.length > 0
              ? gt`Starts after: ${{ phases: phase.dependsOn.map(titleOf).join(", ") }}`
              : null,
          ]
            .filter((line): line is string => line !== null)
            .join(" ")}
        >
          {phase.workflowIds.map((workflowId) => {
            const member = props.library?.workflows.find((entry) => entry.id === workflowId);
            return (
              <ListRow
                key={workflowId}
                label={member?.title ?? workflowId}
                description={
                  member
                    ? gt`${{ id: member.id }} · v${{ version: member.version }}`
                    : gt`Not in this version of the playbook`
                }
                {...(member ? { meta: <WorkflowBadges workflow={member} /> } : {})}
                disabled={member === undefined}
                onPress={() => props.onOpenWorkflow(workflowId)}
              />
            );
          })}
        </ListSection>
      ))}
      {props.suite.synthesis.trim().length > 0 ? (
        <PlainTextBlock title={gt`How the report is combined`} text={props.suite.synthesis} />
      ) : null}
      <AppText textRole="footnote" className="px-1 text-foreground-muted">
        {gt`Run the whole suite as an assessment from desktop or web.`}
      </AppText>
    </View>
  );
}

/**
 * Puts the filled prompt into a new chat draft for the person to review and send. Nothing is sent
 * from here, and the server records the use only after it has checked the person may run it.
 */
function UseInNewChat(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: PlaybookWorkflowDetail;
  readonly library: ReadyPlaybookLibrary | null;
  readonly libraryLoading: boolean;
  readonly initialProjectId: ProjectId | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const { workflow, revision, prompt } = props.detail;
  const projects = useProjects().filter(
    (candidate) => candidate.environmentId === props.environmentId && !candidate.isScratch,
  );
  const [projectId, setProjectId] = useState<ProjectId | null>(props.initialProjectId);
  const project = projects.find((candidate) => candidate.id === projectId) ?? projects[0] ?? null;
  const parameters = extractPromptParameters(prompt);
  const [values, setValues] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false);
  const canStartThreads = useAtomValue(playbook.recordInsert.permissionAtom(props.environmentId));
  const access = props.library?.access ?? null;
  const composed = composePlaybookPrompt({ workflow, revision, prompt, values });

  const blockedReason = !canStartThreads
    ? gt`This device can't start chats on this server.`
    : access === null
      ? props.libraryLoading
        ? gt`Checking what you can run…`
        : gt`Your access to the playbook couldn't be checked.`
      : workflow.status === "rejected" || workflow.status === "deprecated"
        ? gt`Retired and rejected workflows can't be used.`
        : !access.canRun
          ? gt`You don't have permission to run playbook workflows on this server.`
          : !canRunPlaybookWorkflow(workflow, access)
            ? gt`This workflow is still in review. Only people allowed to run drafts can use it.`
            : project === null
              ? gt`Add a project on this server to start a chat.`
              : null;

  const start = async () => {
    if (project === null || blockedReason !== null) return;
    setStarting(true);
    const loaded = await waitForComposerDraftsLoaded().then(
      () => true,
      () => false,
    );
    if (!loaded) {
      setStarting(false);
      Dialog.alert(gt`Couldn't open a new chat`, gt`Drafts could not be loaded.`);
      return;
    }
    // Recorded first: the server refuses a workflow this person may not run, or one that
    // changed since it was opened, before any draft holds its prompt.
    const recorded = await runPlaybookCommand(
      playbook.recordInsert,
      {
        environmentId: props.environmentId,
        input: {
          workflowId: workflow.id,
          commit: revision.commit,
          projectId: project.id,
          threadId: null,
        },
      },
      gt`Couldn't use this workflow`,
      m,
    );
    setStarting(false);
    // Someone who went elsewhere meanwhile isn't pulled into the chat.
    if (recorded === null || !navigation.isFocused()) return;
    const draftId = createNewTaskDraft({
      environmentId: props.environmentId,
      projectId: project.id,
    });
    setComposerDraftText(draftId, composed);
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId: props.environmentId,
          projectId: project.id,
          title: workflow.title,
          draftId,
        },
      },
    });
  };

  return (
    <View className="gap-3">
      <SectionTitle title={gt`Use in a new chat`} />
      <View className="gap-3 rounded-2xl bg-grouped-card p-3">
        {projects.length > 0 && project ? (
          <View className="flex-row flex-wrap items-center gap-2">
            <AppText textRole="footnote" className="text-foreground-muted">
              {gt`Project`}
            </AppText>
            <ListFilterMenu
              label={project.title}
              accessibilityLabel={gt`Choose the project for the new chat`}
              actions={projects.map((candidate) => ({
                id: candidate.id,
                title: candidate.title,
                state: candidate.id === project.id ? "on" : "off",
              }))}
              onSelect={(id) =>
                setProjectId(projects.find((candidate) => candidate.id === id)?.id ?? null)
              }
            />
          </View>
        ) : null}
        {parameters.map((parameter) => (
          <View key={parameter.key} className="gap-1">
            <AppText textRole="footnote" className="font-t3-medium text-foreground">
              {parameter.key}
            </AppText>
            <AppTextInput
              accessibilityLabel={parameter.key}
              placeholder={gt`Leave blank to fill in later`}
              maxLength={PLAYBOOK_LIMITS.parameterValueChars}
              autoCorrect={false}
              value={values[parameter.key] ?? ""}
              onChangeText={(value) =>
                setValues((current) => ({ ...current, [parameter.key]: value }))
              }
            />
          </View>
        ))}
        {parameters.length === 0 ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            {gt`This prompt has no placeholders to fill in.`}
          </AppText>
        ) : null}
        <AppText textRole="footnote" className="text-foreground-muted">
          {gt`The prompt below goes into a new chat draft. Nothing is sent until you send it.`}
        </AppText>
        <Button
          tone="primary"
          icon="plus.bubble"
          label={gt`Use in new chat`}
          loading={starting}
          disabled={starting || blockedReason !== null}
          onPress={() => void start()}
        />
        {blockedReason !== null ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            {blockedReason}
          </AppText>
        ) : null}
      </View>
      <PlainTextBlock title={gt`Prompt preview`} text={composed} />
    </View>
  );
}
