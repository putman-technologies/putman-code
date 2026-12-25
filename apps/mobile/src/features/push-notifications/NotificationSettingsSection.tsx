import { useAtomValue } from "@effect/atom-react";
import { environmentPresentationLabel } from "@t3tools/client-runtime/connection";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { mobilePreferencesAtom } from "../../state/preferences";
import { connectedEnvironmentIdsAtom, environmentPresentations } from "../../state/presentation";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { liveActivitiesSupported, setLiveActivitiesEnabled } from "./liveActivities";
import {
  openNotificationSettings,
  pushNotificationStateAtom,
  sendTestPushNotification,
  setPushNotificationsEnabled,
  type TestPushOutcome,
} from "./pushNotifications";
import { pushStatusSummary } from "./pushRegistrationModel";

type TestState =
  | { readonly state: "idle" }
  | { readonly state: "sending" }
  | { readonly state: "done"; readonly outcome: TestPushOutcome };

/** Phone alerts from the user's own servers, in General like the Mac's Notifications section. */
export function NotificationSettingsSection() {
  const gt = useGT();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const push = useAtomValue(pushNotificationStateAtom);
  const connectedEnvironmentIds = useAtomValue(connectedEnvironmentIdsAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  // One change at a time, so a slow permission prompt never races a later switch.
  const [changing, setChanging] = useState(false);
  const [test, setTest] = useState<TestState>({ state: "idle" });

  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const enabled = AsyncResult.isSuccess(preferences)
    ? preferences.value.pushNotificationsEnabled !== false
    : true;
  const liveActivitiesEnabled = AsyncResult.isSuccess(preferences)
    ? preferences.value.liveActivitiesEnabled !== false
    : true;
  const summary = pushStatusSummary({
    enabled,
    permission: push.permission,
    connectedEnvironmentIds,
    statuses: push.environments,
  });
  const status = {
    off: gt`Off`,
    "permission-denied":
      Platform.OS === "ios"
        ? gt`Allow notifications in iOS Settings`
        : gt`Allow notifications in Android settings`,
    "server-unavailable": gt`Your server can't send notifications yet`,
    on: gt`On`,
  }[summary];

  const problems: string[] = [];
  if (enabled && push.tokenError !== null) problems.push(push.tokenError);
  for (const environmentId of connectedEnvironmentIds) {
    const environment = push.environments.get(environmentId);
    if (environment?.state !== "failed") continue;
    const presentation = presentations.get(environmentId);
    problems.push(
      gt`${{ environment: presentation ? environmentPresentationLabel(presentation) : environmentId }}: ${{ error: environment.message }}`,
    );
  }

  const change = (value: boolean) => {
    setChanging(true);
    setTest({ state: "idle" });
    setPushNotificationsEnabled(value)
      .catch((error: unknown) => {
        console.warn("[push] could not change the notification setting", error);
      })
      .finally(() => setChanging(false));
  };

  const changeLiveActivities = (value: boolean) => {
    setChanging(true);
    setLiveActivitiesEnabled(value)
      .catch((error: unknown) => {
        console.warn("[live-activities] could not change the Live Activities setting", error);
      })
      .finally(() => setChanging(false));
  };

  const sendTest = () => {
    setTest({ state: "sending" });
    sendTestPushNotification()
      .then((outcome) => setTest({ state: "done", outcome }))
      .catch((error: unknown) => {
        console.warn("[push] the test notification failed", error);
        setTest({
          state: "done",
          outcome: { kind: "not-sent", message: error instanceof Error ? error.message : "" },
        });
      });
  };

  return (
    <View className="gap-3">
      <SettingsSection title={gt`Notifications`}>
        <SettingsSwitchRow
          icon="bell.badge"
          label={gt`Agent alerts`}
          subtitle={status}
          disabled={!ready || changing}
          value={enabled}
          onValueChange={change}
        />
        {liveActivitiesSupported ? (
          <View className="border-t border-border-subtle">
            <SettingsSwitchRow
              icon="iphone"
              label={gt`Live Activities`}
              subtitle={
                enabled
                  ? gt`Agent work on the Lock Screen and in the Dynamic Island`
                  : gt`Needs agent alerts`
              }
              disabled={!ready || changing || !enabled}
              value={liveActivitiesEnabled}
              onValueChange={changeLiveActivities}
            />
          </View>
        ) : null}
        {summary === "permission-denied" ? (
          <View className="border-t border-border-subtle">
            <ListActionRow
              icon="gearshape"
              label={Platform.OS === "ios" ? gt`Open iOS Settings` : gt`Open Android settings`}
              onPress={openNotificationSettings}
            />
          </View>
        ) : null}
        <View className="border-t border-border-subtle">
          <ListActionRow
            icon="envelope.badge"
            label={gt`Send test notification`}
            disabled={!enabled || connectedEnvironmentIds.length === 0}
            loading={test.state === "sending"}
            onPress={sendTest}
          />
        </View>
      </SettingsSection>
      <Text className="px-2 text-sm leading-normal text-foreground-muted">
        <T>
          Your servers alert this phone when an agent finishes, fails, or needs your input. Alerts
          about the chat you have open stay quiet.
        </T>
      </Text>
      {test.state === "done" ? (
        <Text
          className={
            test.outcome.kind === "sent"
              ? "px-2 text-sm leading-normal text-foreground-muted"
              : "px-2 text-sm leading-normal text-danger-foreground"
          }
        >
          {test.outcome.kind === "sent"
            ? gt`Test notification sent.`
            : test.outcome.message || gt`The test notification was not sent.`}
        </Text>
      ) : null}
      {problems.map((problem) => (
        <Text key={problem} className="px-2 text-sm leading-normal text-danger-foreground">
          {problem}
        </Text>
      ))}
    </View>
  );
}
