import { playbookErrorMessage } from "@t3tools/client-runtime/state/playbook";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PlaybookExecutionFindings,
  PlaybookFinding,
  PlaybookWorkflow,
  ThreadId,
} from "@t3tools/contracts";
import { countFindingsBySeverity } from "@t3tools/shared/playbook";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { StatusPill } from "../../components/StatusPill";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRow } from "../../components/ui/ListRow";
import type { MessageResolver } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironments } from "../../state/environments";
import {
  confidenceLabel,
  servesPlaybook,
  severityTone,
  workflowStatusTone,
} from "./playbookPresentation";

/** Runs a playbook action; resolves to its value, or to null after an alert says why. */
export async function runPlaybookCommand<W, A, E>(
  command: AtomCommand<W, A, E>,
  target: W,
  failureTitle: string,
  resolve: MessageResolver,
): Promise<A | null> {
  const result = await runAtomCommand(appAtomRegistry, command, target, { reportFailure: false });
  if (result._tag === "Success") return result.value;
  if (!isAtomCommandInterrupted(result))
    Dialog.alert(failureTitle, playbookErrorMessage(squashAtomCommandFailure(result), resolve));
  return null;
}

/** Opens a playbook run's thread on top of the current page. */
export function useOpenPlaybookThread() {
  const navigation = useNavigation();
  return (environmentId: EnvironmentId, threadId: ThreadId) =>
    navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }));
}

/** Environments whose server says it serves the Engineering Playbook. */
export function usePlaybookEnvironments() {
  return useEnvironments().environments.filter((environment) =>
    servesPlaybook(environment.serverConfig),
  );
}

/**
 * Whether a playbook page can load for this environment. `unsupported` is set only once the
 * server's descriptor is known and lacks the playbook, so older servers say to update instead of
 * failing a request they don't know.
 */
export function useConnectedEnvironment(environmentId: EnvironmentId) {
  const environment = useEnvironments().environments.find(
    (candidate) => candidate.environmentId === environmentId,
  );
  return {
    environment: environment ?? null,
    connected: environment?.connection.phase === "connected",
    unsupported:
      environment !== undefined &&
      environment.serverConfig !== null &&
      !servesPlaybook(environment.serverConfig),
  };
}

export function UnsupportedServer(props: { readonly label: string | null }) {
  const gt = useGT();
  return (
    <EmptyState
      variant="plain"
      title={
        props.label === null
          ? gt`Update this server to use the Engineering Playbook`
          : gt`Update ${{ environment: props.label }} to use the Engineering Playbook`
      }
      detail={gt`Its version of PutmanCode doesn't include the Engineering Playbook yet.`}
    />
  );
}

export function DisconnectedEnvironment(props: { readonly label: string | null }) {
  const gt = useGT();
  return (
    <EmptyState
      variant="plain"
      title={
        props.label === null
          ? gt`That environment isn't connected`
          : gt`${{ environment: props.label }} isn't connected`
      }
      detail={gt`Connect to it to see its Engineering Playbook.`}
    />
  );
}

export function QueryFailure(props: { readonly error: unknown; readonly onRetry: () => void }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <EmptyState
      variant="plain"
      title={gt`Couldn't load the playbook`}
      detail={playbookErrorMessage(props.error, m)}
      actionLabel={gt`Retry`}
      onAction={props.onRetry}
    />
  );
}

export function LoadingText(props: { readonly label: string }) {
  return <AppText className="py-6 text-center text-foreground-muted">{props.label}</AppText>;
}

/** A workflow's status, and that it is a suite, as pills under its title. */
export function WorkflowBadges(props: {
  readonly workflow: Pick<PlaybookWorkflow, "status" | "kind" | "suite">;
}) {
  const gt = useGT();
  const m = useMessages();
  const phases = props.workflow.suite?.phases.length ?? 0;
  return (
    <View className="flex-row flex-wrap gap-1.5">
      <StatusPill size="compact" {...workflowStatusTone(props.workflow.status, m)} />
      {props.workflow.kind === "suite" ? (
        <StatusPill
          size="compact"
          label={
            phases === 1 ? gt`Suite · 1 phase` : gt`Suite · ${{ count: String(phases) }} phases`
          }
          pillClassName="bg-update"
          textClassName="text-update-foreground"
        />
      ) : null}
    </View>
  );
}

export function WorkflowRow(props: {
  readonly workflow: PlaybookWorkflow;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { workflow } = props;
  return (
    <ListRow
      label={workflow.title}
      description={gt`${{ id: workflow.id }} · v${{ version: workflow.version }}`}
      meta={<WorkflowBadges workflow={workflow} />}
      onPress={props.onPress}
    />
  );
}

/** "2 critical · 1 high", most severe first; empty severities are left out. */
export function SeveritySummary(props: {
  readonly findings: ReadonlyArray<Pick<PlaybookFinding, "severity">>;
}) {
  const m = useMessages();
  const counts = countFindingsBySeverity(props.findings);
  const severities = (["critical", "high", "medium", "low", "info"] as const).filter(
    (severity) => counts[severity] > 0,
  );
  return (
    <View className="flex-row flex-wrap gap-1.5">
      {severities.map((severity) => {
        const tone = severityTone(severity, m);
        return (
          <StatusPill
            key={severity}
            size="compact"
            {...tone}
            label={`${tone.label} ${counts[severity]}`}
          />
        );
      })}
    </View>
  );
}

function FindingField(props: { readonly label: string; readonly text: string }) {
  if (props.text.length === 0) return null;
  return (
    <View className="gap-0.5">
      <AppText textRole="label" className="font-t3-medium text-foreground-muted">
        {props.label}
      </AppText>
      {/* Agent output: shown as plain text, never as Markdown or markup. */}
      <AppText selectable textRole="footnote" className="text-foreground">
        {props.text}
      </AppText>
    </View>
  );
}

/** One finding as plain text. Its fields come from an agent's reply and are untrusted. */
export function FindingCard(props: {
  readonly finding: PlaybookFinding;
  /** The run it came from, for an assessment's combined list. */
  readonly source?: Pick<PlaybookExecutionFindings, "workflowId" | "workflowTitle">;
}) {
  const gt = useGT();
  const m = useMessages();
  const { finding } = props;
  return (
    <View className="gap-2 rounded-2xl bg-grouped-card p-3">
      <View className="flex-row flex-wrap items-center gap-1.5">
        <StatusPill size="compact" {...severityTone(finding.severity, m)} />
        <AppText textRole="label" className="text-foreground-muted">
          {confidenceLabel(finding.confidence, m)}
        </AppText>
      </View>
      <AppText selectable className="font-t3-bold text-foreground">
        {finding.title}
      </AppText>
      {props.source ? (
        <AppText textRole="label" className="text-foreground-muted">
          {gt`From ${{ workflow: props.source.workflowTitle }} (${{ id: props.source.workflowId }})`}
        </AppText>
      ) : null}
      <FindingField label={gt`Evidence`} text={finding.evidence} />
      <FindingField label={gt`Impact`} text={finding.impact} />
      <FindingField label={gt`Recommendation`} text={finding.recommendation} />
      <FindingField label={gt`Acceptance test`} text={finding.acceptanceTest} />
    </View>
  );
}

/** Findings are read from agent replies; they are advice for a person to check. */
export function FindingsDisclaimer() {
  const gt = useGT();
  return (
    <AppText textRole="footnote" className="text-foreground-muted">
      {gt`AI findings are advisory and need human review. Turning findings into issues is on desktop and web.`}
    </AppText>
  );
}

export function SectionTitle(props: { readonly title: string }) {
  return (
    <AppText textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
      {props.title}
    </AppText>
  );
}
