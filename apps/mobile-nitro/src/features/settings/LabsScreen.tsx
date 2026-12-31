import { backgroundCompactionDescription } from "@t3tools/client-runtime/contract-labels";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type AgentFeedbackMode,
  AuthSettingsWriteScope,
  type EnvironmentId,
  isManagedSettingPath,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { Text, TextInput, View } from "nitro-ui-renderer";

import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  environmentSession,
  serverEnvironment,
  sessionHasScope,
  useEnvironmentScope,
} from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ChoiceRow, Note, SettingsPage, ToggleRow } from "./controls.tsx";

interface LabsEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly config: EnvironmentServerConfig;
}

type MachineBetaSetting =
  | "fastWorktreeCheckout"
  | "threadGroupsEnabled"
  | "backgroundCompactionEnabled";

const AGENT_FEEDBACK_CHOICES: ReadonlyArray<{
  readonly mode: AgentFeedbackMode;
  readonly title: string;
  readonly description: string;
}> = [
  { mode: "off", title: msg("Off"), description: msg("Agents send no feedback.") },
  {
    mode: "on-request",
    title: msg("When I ask"),
    description: msg("When you ask, you see a short report and send it if you approve."),
  },
  {
    mode: "auto",
    title: msg("Automatic"),
    description: msg("Agents also report Stoke problems they hit on their own."),
  },
];

const updateSettings = (environmentId: EnvironmentId, patch: ServerSettingsPatch) =>
  void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
    environmentId,
    input: { patch },
  });

/** Machines that honor notesVaultPath and let this session change their settings. */
const notesVaultEnvironmentIdsAtom = Atom.make((get) => {
  const ids = new Set<EnvironmentId>();
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    if (
      presentation.serverConfig?.environment.capabilities.notesVault === true &&
      sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthSettingsWriteScope,
      )
    ) {
      ids.add(environmentId);
    }
  }
  return ids;
}).pipe(Atom.withLabel("nitro:labs-notes-vault-environments"));

function useConnectedEnvironments(): ReadonlyArray<LabsEnvironment> {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const environments: LabsEnvironment[] = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected" || presentation.serverConfig === null) {
      continue;
    }
    environments.push({
      environmentId,
      label: presentation.entry.target.label,
      config: presentation.serverConfig,
    });
  }
  return environments;
}

/** apps/mobile's Labs page: per-machine betas, each machine's own setting deciding. */
export function LabsScreen() {
  const loaded = useAtomValue(preferencesLoadedAtom);
  const accepted = useAtomValue(preferencesAtom, (prefs) => prefs.labsWarningAccepted);
  return loaded && !accepted ? <LabsWarning /> : <LabsSettings />;
}

/** Shown until accepted once, so nobody turns on a Labs feature without knowing it is unfinished. */
function LabsWarning() {
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea("bottom");
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <ScrollPage gap={36} paddingTop={32} paddingBottom={24} paddingHorizontal={32}>
        <View key="header" layout={{ alignItems: "center", gap: 20 }}>
          <Icon name="flask" size={44} color={theme.warningForeground} />
          <Text
            fontSize={24}
            fontWeight="bold"
            color={theme.foreground}
            textAlign="center"
            numberOfLines={0}
          >
            {m(msg("Labs features are not stable"))}
          </Text>
        </View>
        <View key="points" layout={{ gap: 24 }}>
          <LabsWarningPoint
            icon="hammer"
            title={m(msg("Still being built"))}
            body={m(msg("Features here can change or go away in any update."))}
          />
          <LabsWarningPoint
            icon="exclamationmark.triangle"
            title={m(msg("Things can break"))}
            body={m(msg("Some act on your threads and machines, so expect rough edges."))}
          />
          <LabsWarningPoint
            icon="slider.horizontal.3"
            title={m(msg("You stay in control"))}
            body={m(
              msg("Turn on only what you want to try. You can turn any of them off here later."),
            )}
          />
        </View>
      </ScrollPage>
      <View
        layout={{
          paddingTop: 12,
          paddingLeft: 24,
          paddingRight: 24,
          paddingBottom: Math.max(insets.bottom, 18) + 6,
        }}
      >
        <Button
          tone="primary"
          fullWidth
          label={m(msg("I understand"))}
          onPress={() => void savePreferences({ labsWarningAccepted: true })}
        />
      </View>
    </View>
  );
}

function LabsWarningPoint(props: {
  readonly icon: string;
  readonly title: string;
  readonly body: string;
}) {
  const theme = useTheme();
  return (
    <View layout={{ flexDirection: "row", gap: 16 }}>
      <Icon name={props.icon} size={26} color={theme.primaryText} />
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={16} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
          {props.title}
        </Text>
        <Text fontSize={16} color={theme.secondary} numberOfLines={0}>
          {props.body}
        </Text>
      </View>
    </View>
  );
}

function LabsSettings() {
  const m = useMessages();
  const boringSidebarEnabled = useAtomValue(preferencesAtom, (prefs) => prefs.boringSidebarEnabled);
  const environments = useConnectedEnvironments();
  const threadGroups = environments.filter(
    (entry) => entry.config.environment.capabilities.threadGroups,
  );
  const fastCheckout = environments.filter(
    (entry) => entry.config.environment.capabilities.fastWorktreeCheckout === true,
  );
  const feedback = environments.filter(
    (entry) => entry.config.environment.capabilities.agentFeedback === true,
  );
  const notesVaultIds = useAtomValue(notesVaultEnvironmentIdsAtom);
  const notesVault = environments.filter((entry) => notesVaultIds.has(entry.environmentId));
  return (
    <SettingsPage>
      <GroupedSection
        key="sidebar"
        title={m(msg("Sidebar"))}
        footer={m(
          msg(
            "Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders.",
          ),
        )}
      >
        <ToggleRow
          title={m(msg("Boring sidebar (group by project)"))}
          value={boringSidebarEnabled}
          onChange={(value) => void savePreferences({ boringSidebarEnabled: value })}
        />
      </GroupedSection>
      {threadGroups.length === 0 ? null : (
        <GroupedSection
          key="groups"
          title={m(msg`Beta: ${{ feature: m(msg("Thread groups")) }}`)}
          footer={m(
            msg(
              "In the web or desktop sidebar, choose Add to group… or Move to group… (under Organize if shown). Forks and agent-started threads join automatically. Subagents stay separate.",
            ),
          )}
        >
          {threadGroups.map((entry) => (
            <MachineBetaRow
              key={entry.environmentId}
              environment={entry}
              setting="threadGroupsEnabled"
            />
          ))}
        </GroupedSection>
      )}
      {fastCheckout.length === 0 ? null : (
        <GroupedSection
          key="checkout"
          title={m(msg`Beta: ${{ feature: m(msg("Fast worktree checkout")) }}`)}
          footer={m(
            msg(
              "On a Mac, clone new worktrees from a checkout cached in the Stoke home folder instead of writing every file. Uses Git’s normal checkout when it can’t. Turning it off deletes the cache.",
            ),
          )}
        >
          {fastCheckout.map((entry) => (
            <MachineBetaRow
              key={entry.environmentId}
              environment={entry}
              setting="fastWorktreeCheckout"
            />
          ))}
        </GroupedSection>
      )}
      {environments.length === 0 ? null : (
        <GroupedSection
          key="compaction"
          title={m(msg`Beta: ${{ feature: m(msg("Background compaction")) }}`)}
          footer={m(backgroundCompactionDescription)}
        >
          {environments.map((entry) => (
            <MachineBetaRow
              key={entry.environmentId}
              environment={entry}
              setting="backgroundCompactionEnabled"
            />
          ))}
        </GroupedSection>
      )}
      {notesVault.length === 0 ? null : (
        <GroupedSection
          key="notes-vault"
          title={m(msg`Beta: ${{ feature: m(msg("Notes vault")) }}`)}
          footer={m(
            msg(
              "A folder of Markdown notes, such as an Obsidian vault. Your agents search it, save decisions and a daily log there, and Stoke adds a summary when you settle a chat. Open chats pick it up when their agent restarts. Leave empty to turn off.",
            ),
          )}
        >
          {notesVault.map((entry) => (
            <NotesVaultRow key={entry.environmentId} environment={entry} />
          ))}
        </GroupedSection>
      )}
      {feedback.map((entry) => (
        <AgentFeedbackSection
          key={`feedback:${entry.environmentId}`}
          environment={entry}
          single={feedback.length === 1}
        />
      ))}
      {feedback.length === 0 ? null : (
        <Note key="feedback-note">
          {m(
            msg(
              "A report you ask for is shown to you first in a card, with an outline of recent turns. Turn on Include the conversation there to add the messages of the turns the report is about.",
            ),
          )}
        </Note>
      )}
      {environments.length === 0 ? (
        <Note key="empty">{m(msg("Connect an environment to try its betas."))}</Note>
      ) : null}
    </SettingsPage>
  );
}

function MachineBetaRow(props: {
  readonly environment: LabsEnvironment;
  readonly setting: MachineBetaSetting;
}) {
  const { environment, setting } = props;
  const m = useMessages();
  const writable = useEnvironmentScope(environment.environmentId, AuthSettingsWriteScope);
  const policy = environment.config.managedPolicy;
  const managed = isManagedSettingPath(policy, setting);
  return (
    <ToggleRow
      title={environment.label}
      {...(managed
        ? {
            description: m(msg`Managed by ${{ organization: policy?.organization }}.`),
          }
        : {})}
      value={environment.config.settings[setting] === true}
      disabled={managed || !writable}
      onChange={(value) => updateSettings(environment.environmentId, { [setting]: value })}
    />
  );
}

/** Nitro's TextInput reports no end of editing, so a Save button commits and leaving saves too. */
function NotesVaultRow(props: { readonly environment: LabsEnvironment }) {
  const { environment } = props;
  const m = useMessages();
  const theme = useTheme();
  const saved = environment.config.settings.notesVaultPath;
  const policy = environment.config.managedPolicy;
  const managed = isManagedSettingPath(policy, "notesVaultPath");
  const draft = useRef<{ readonly text: string; readonly over: string } | null>(null);
  const [editedOver, setEditedOver] = useState<string | null>(null);
  const commit = () => {
    const typed = draft.current;
    draft.current = null;
    // Drop a draft typed over an older saved value: the updated value has already remounted the field.
    if (typed === null || typed.over !== saved) return;
    const value = typed.text.trim();
    if (value !== saved) updateSettings(environment.environmentId, { notesVaultPath: value });
  };
  const commitOnExit = useEffectEvent(commit);
  useEffect(() => () => commitOnExit(), []);
  return (
    <View layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 14 }}>
      <Text fontSize={17} color={theme.foreground}>
        {environment.label}
      </Text>
      {managed ? (
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(msg`Managed by ${{ organization: policy?.organization }}.`)}
        </Text>
      ) : null}
      <View
        key={saved}
        layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
        style={{ background: theme.inputBackground, cornerRadius: 12 }}
      >
        <TextInput
          defaultValue={saved}
          placeholder="~/Obsidian/Notes"
          onTextChanged={(change) => {
            draft.current = { text: change.text, over: saved };
            setEditedOver(change.text.trim() === saved ? null : saved);
          }}
          onBeforeTextChange={(edit) => (managed ? edit.text : edit.proposedText)}
          layout={{ minHeight: 36 }}
        />
      </View>
      {editedOver === saved ? (
        <View layout={{ alignItems: "flex-end" }}>
          <Button
            label={m(msg("Save folder"))}
            tone="secondary"
            onPress={() => {
              setEditedOver(null);
              commit();
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

function AgentFeedbackSection(props: {
  readonly environment: LabsEnvironment;
  readonly single: boolean;
}) {
  const { environment } = props;
  const m = useMessages();
  const writable = useEnvironmentScope(environment.environmentId, AuthSettingsWriteScope);
  const policy = environment.config.managedPolicy;
  const managed = isManagedSettingPath(policy, "agentFeedback");
  const mode = environment.config.settings.agentFeedback.mode;
  return (
    <GroupedSection
      title={
        props.single
          ? m(msg("Beta: Agent feedback"))
          : m(msg`Beta: Agent feedback · ${{ label: environment.label }}`)
      }
      {...(managed
        ? { footer: m(msg`Managed by ${{ organization: policy?.organization }}.`) }
        : {})}
    >
      {AGENT_FEEDBACK_CHOICES.map((choice) => (
        <ChoiceRow
          key={choice.mode}
          title={m(choice.title)}
          description={m(choice.description)}
          selected={mode === choice.mode}
          disabled={managed || !writable}
          onPress={() =>
            updateSettings(environment.environmentId, { agentFeedback: { mode: choice.mode } })
          }
        />
      ))}
    </GroupedSection>
  );
}
