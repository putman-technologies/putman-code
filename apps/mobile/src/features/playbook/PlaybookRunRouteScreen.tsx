import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { consolidatePlaybookFindings } from "@t3tools/shared/playbook";
import type { StaticScreenProps } from "@react-navigation/native";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react-native";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { playbook } from "../../state/playbook";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  DisconnectedEnvironment,
  FindingCard,
  FindingsDisclaimer,
  LoadingText,
  QueryFailure,
  SeveritySummary,
  useConnectedEnvironment,
  UnsupportedServer,
  useOpenPlaybookThread,
} from "./PlaybookComponents";

type Params = StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly executionId: string;
}>;

/** One run from your history: its thread, and the findings its reply reported. */
export function PlaybookRunRouteScreen({ route }: Params) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { environment, connected, unsupported } = useConnectedEnvironment(
    route.params.environmentId,
  );
  return (
    <SettingsScreen title={gt`Playbook run`}>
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
          <RunFindings
            environmentId={route.params.environmentId}
            executionId={route.params.executionId}
          />
        ) : (
          <DisconnectedEnvironment label={environment?.label ?? null} />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function RunFindings(props: {
  readonly environmentId: EnvironmentId;
  readonly executionId: string;
}) {
  const gt = useGT();
  const openThread = useOpenPlaybookThread();
  const target = { environmentId: props.environmentId, input: { executionId: props.executionId } };
  const result = useAtomValue(playbook.findings(target));
  if (result._tag === "Initial") return <LoadingText label={gt`Loading findings…`} />;
  if (result._tag === "Failure")
    return (
      <QueryFailure
        error={Cause.squash(result.cause)}
        onRetry={() => appAtomRegistry.refresh(playbook.findings(target))}
      />
    );
  const report = result.value;
  const findings = consolidatePlaybookFindings([report]);
  const threadId = report.threadId;
  return (
    <>
      <View className="gap-2 rounded-2xl bg-grouped-card p-4">
        <AppText textRole="headline" className="font-t3-bold text-foreground">
          {report.workflowTitle}
        </AppText>
        <AppText textRole="footnote" className="text-foreground-muted">
          {report.workflowId}
        </AppText>
        {threadId !== null ? (
          <Button
            tone="secondary"
            icon="text.bubble"
            label={gt`Open thread`}
            onPress={() => openThread(props.environmentId, threadId)}
          />
        ) : null}
      </View>
      {threadId === null ? (
        <EmptyState
          variant="plain"
          title={gt`No thread linked`}
          detail={gt`There's no thread to read findings from: the prompt was put into a chat draft, or the run hasn't started.`}
        />
      ) : report.state === "pending" ? (
        <EmptyState
          variant="plain"
          title={gt`No reply yet`}
          detail={gt`Findings appear once the thread finishes its reply.`}
          actionLabel={gt`Check again`}
          onAction={() => appAtomRegistry.refresh(playbook.findings(target))}
        />
      ) : report.state === "none" ? (
        <EmptyState
          variant="plain"
          title={gt`No findings reported`}
          detail={gt`The reply didn't include a findings block.`}
        />
      ) : report.state === "invalid" ? (
        <Notice
          tone="danger"
          icon="exclamationmark.triangle"
          message={gt`The findings block couldn't be read: ${{ problem: report.problem ?? gt`unknown problem` }}`}
        />
      ) : findings.length === 0 ? (
        <EmptyState
          variant="plain"
          title={gt`Nothing found`}
          detail={gt`The reply reported no confirmed findings.`}
        />
      ) : (
        <>
          <SeveritySummary findings={findings} />
          {findings.map((finding) => (
            <FindingCard key={finding.key} finding={finding} />
          ))}
        </>
      )}
      <FindingsDisclaimer />
    </>
  );
}
