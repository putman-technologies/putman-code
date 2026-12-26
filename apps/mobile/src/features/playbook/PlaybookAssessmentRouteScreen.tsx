import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  PlaybookAssessmentDetail,
  PlaybookExecution,
} from "@t3tools/contracts";
import { consolidatePlaybookFindings } from "@t3tools/shared/playbook";
import type { StaticScreenProps } from "@react-navigation/native";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill } from "../../components/StatusPill";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects } from "../../state/entities";
import { playbook } from "../../state/playbook";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  DisconnectedEnvironment,
  FindingCard,
  FindingsDisclaimer,
  LoadingText,
  QueryFailure,
  SectionTitle,
  SeveritySummary,
  runPlaybookCommand,
  useConnectedEnvironment,
  UnsupportedServer,
  useOpenPlaybookThread,
} from "./PlaybookComponents";
import {
  assessmentStatusTone,
  canCancelAssessment,
  canContinueAssessment,
  executionStatusTone,
  groupExecutionsByPhase,
} from "./playbookPresentation";
import { formatPlaybookTime } from "./playbookTime";

const LIBRARY_INPUT = {} as const;

type Params = StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly assessmentId: string;
}>;

/** One of your assessments: its runs by phase, and the findings they reported together. */
export function PlaybookAssessmentRouteScreen({ route }: Params) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { environment, connected, unsupported } = useConnectedEnvironment(
    route.params.environmentId,
  );
  return (
    <SettingsScreen title={gt`Assessment`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 p-4"
        contentContainerStyle={{
          paddingBottom: Platform.OS === "ios" ? 18 : Math.max(insets.bottom, 18) + 18,
        }}
      >
        {unsupported ? (
          <UnsupportedServer label={environment?.label ?? null} />
        ) : connected ? (
          <Assessment
            environmentId={route.params.environmentId}
            assessmentId={route.params.assessmentId}
          />
        ) : (
          <DisconnectedEnvironment label={environment?.label ?? null} />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function Assessment(props: {
  readonly environmentId: EnvironmentId;
  readonly assessmentId: string;
}) {
  const gt = useGT();
  const target = {
    environmentId: props.environmentId,
    input: { assessmentId: props.assessmentId },
  };
  const result = useAtomValue(playbook.assessment(target));
  if (result._tag === "Initial") return <LoadingText label={gt`Loading the assessment…`} />;
  if (result._tag === "Failure")
    return (
      <QueryFailure
        error={Cause.squash(result.cause)}
        onRetry={() => appAtomRegistry.refresh(playbook.assessment(target))}
      />
    );
  return <AssessmentBody environmentId={props.environmentId} detail={result.value} />;
}

function AssessmentBody(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: PlaybookAssessmentDetail;
}) {
  const gt = useGT();
  const m = useMessages();
  const { assessment, executions, reports } = props.detail;
  const libraryResult = useAtomValue(
    playbook.library({ environmentId: props.environmentId, input: LIBRARY_INPUT }),
  );
  const library =
    libraryResult._tag === "Success" && libraryResult.value.state === "ready"
      ? libraryResult.value
      : null;
  const suite =
    assessment.suiteId === null
      ? null
      : (library?.workflows.find((workflow) => workflow.id === assessment.suiteId)?.suite ?? null);
  const project = useProjects().find(
    (candidate) =>
      candidate.environmentId === props.environmentId && candidate.id === assessment.projectId,
  );
  const mayCancel =
    useAtomValue(playbook.cancelAssessment.permissionAtom(props.environmentId)) &&
    canCancelAssessment(assessment.status);
  const mayContinue =
    useAtomValue(playbook.continueAssessment.permissionAtom(props.environmentId)) &&
    canContinueAssessment(assessment.status);
  const [pending, setPending] = useState<"cancel" | "continue" | null>(null);
  const commandTarget = {
    environmentId: props.environmentId,
    input: { assessmentId: assessment.assessmentId },
  };
  const cancel = () =>
    Dialog.confirm({
      title: gt`Cancel this assessment?`,
      message: gt`Runs that haven't started won't start. This can't be undone.`,
      confirmText: gt`Cancel assessment`,
      cancelText: gt`Keep running`,
      destructive: true,
      onConfirm: () => {
        setPending("cancel");
        void runPlaybookCommand(
          playbook.cancelAssessment,
          commandTarget,
          gt`Couldn't cancel the assessment`,
          m,
        ).finally(() => setPending(null));
      },
    });
  const resume = () =>
    Dialog.confirm({
      title: gt`Continue this assessment?`,
      message: gt`Later phases run even though a run they depend on failed. Their findings may be incomplete.`,
      confirmText: gt`Continue`,
      onConfirm: () => {
        setPending("continue");
        void runPlaybookCommand(
          playbook.continueAssessment,
          commandTarget,
          gt`Couldn't continue the assessment`,
          m,
        ).finally(() => setPending(null));
      },
    });
  const findings = consolidatePlaybookFindings(reports);
  const unreadable = reports.filter((report) => report.state === "invalid");
  const groups = groupExecutionsByPhase(executions, suite);

  return (
    <>
      <View className="gap-2 rounded-2xl bg-grouped-card p-4">
        <AppText textRole="headline" className="font-t3-bold text-foreground">
          {assessment.title}
        </AppText>
        <View className="flex-row flex-wrap items-center gap-1.5">
          <StatusPill size="compact" {...assessmentStatusTone(assessment.status, m)} />
        </View>
        <AppText textRole="footnote" className="text-foreground-muted">
          {gt`${{ done: String(assessment.completed) }} of ${{ total: String(assessment.total) }} done · ${{ running: String(assessment.running) }} running · ${{ queued: String(assessment.queued) }} queued · ${{ failed: String(assessment.failed) }} failed · ${{ cancelled: String(assessment.cancelled) }} cancelled`}
        </AppText>
        <AppText textRole="footnote" className="text-foreground-muted">
          {gt`${{ project: project?.title ?? gt`Unknown project` }} · started ${{ time: formatPlaybookTime(assessment.createdAt) }} · ${{ concurrency: String(assessment.concurrency) }} at a time · ${{ commit: assessment.commit.slice(0, 7) }}`}
        </AppText>
        {assessment.deadlineAt ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            {gt`Stops queuing runs at ${{ time: formatPlaybookTime(assessment.deadlineAt) }}`}
          </AppText>
        ) : null}
      </View>
      {assessment.status === "blocked" ? (
        <Notice
          icon="exclamationmark.triangle"
          message={gt`Blocked: a run failed in a phase that later phases depend on. Continue anyway, or cancel.`}
        />
      ) : null}
      {mayCancel || mayContinue ? (
        <View className="flex-row flex-wrap gap-2">
          {mayContinue ? (
            <Button
              tone="primary"
              size="compact"
              icon="play.fill"
              label={gt`Continue`}
              loading={pending === "continue"}
              disabled={pending !== null}
              onPress={resume}
            />
          ) : null}
          {mayCancel ? (
            <Button
              tone="danger"
              size="compact"
              icon="stop.fill"
              label={gt`Cancel assessment`}
              loading={pending === "cancel"}
              disabled={pending !== null}
              onPress={cancel}
            />
          ) : null}
        </View>
      ) : null}
      {groups.map((group, index) => (
        <ListSection
          key={group.id ?? "unphased"}
          title={
            group.id === null
              ? gt`Runs`
              : gt`${{ number: String(index + 1) }}. ${{ phase: group.title ?? group.id }}`
          }
        >
          {group.executions.map((execution) => (
            <ExecutionRow
              key={execution.executionId}
              environmentId={props.environmentId}
              execution={execution}
            />
          ))}
        </ListSection>
      ))}
      <View className="gap-3">
        <SectionTitle title={gt`Findings`} />
        {unreadable.map((report) => (
          <Notice
            key={report.executionId}
            tone="danger"
            icon="exclamationmark.triangle"
            message={gt`${{ workflow: report.workflowTitle }}: the findings block couldn't be read. ${{ problem: report.problem ?? "" }}`}
          />
        ))}
        {findings.length === 0 ? (
          <AppText className="text-foreground-muted">
            {assessment.status === "running" || assessment.status === "blocked"
              ? gt`No findings yet. They appear as runs finish.`
              : gt`The runs reported no findings.`}
          </AppText>
        ) : (
          <>
            <SeveritySummary findings={findings} />
            {findings.map((finding) => (
              <FindingCard key={finding.key} finding={finding} source={finding.report} />
            ))}
          </>
        )}
        <FindingsDisclaimer />
      </View>
    </>
  );
}

function ExecutionRow(props: {
  readonly environmentId: EnvironmentId;
  readonly execution: PlaybookExecution;
}) {
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenPlaybookThread();
  const { execution } = props;
  const threadId = execution.threadId;
  return (
    <ListRow
      label={execution.workflowTitle}
      description={
        threadId === null
          ? gt`${{ id: execution.workflowId }} · no thread yet`
          : gt`${{ id: execution.workflowId }} · open thread`
      }
      meta={<StatusPill size="compact" {...executionStatusTone(execution.status, m)} />}
      disabled={threadId === null}
      onPress={() => {
        if (threadId !== null) openThread(props.environmentId, threadId);
      }}
    />
  );
}
