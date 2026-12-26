import {
  NAVIGATION_BAR_CAPACITY,
  overflowNavigationTabs,
} from "../layout/workspace/navigation-tab-order";
import { NAVIGATION_TAB_ICONS, WORKSPACE_TAB_LABELS } from "../layout/workspace/navigation-tabs";
import { currentWorkspaceSelections } from "../layout/workspace/workspace-selection-store";
import { rememberedSettingsPage } from "../layout/workspace/workspace-tab-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { EmptyState } from "../../components/ui/EmptyState";
import { useNavigation, useNavigationState } from "@react-navigation/native";
import { use, type ComponentProps } from "react";
import { Platform, Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { deriveProjectGroupLabel } from "@t3tools/client-runtime/state/project-grouping";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection, SettingsSidebarContext } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";
import type { SettingsPageTarget } from "./components/settings-page-targets";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { filterSettingsSections } from "./settings-search";
import { openSettings } from "./settings-navigation";
import { usePaneRole } from "../../components/ui/Pane";
import { useGT, useMessages } from "gt-react-native";
import { usePutmanPlusStatus } from "../putmanplus/putmanPlus";
import { servesPlaybook } from "../playbook/playbookPresentation";
import { useEnvironments } from "../../state/environments";

export function SettingsRouteScreen() {
  const list = useSettingsListPlacement();
  return <SettingsListScreen sidebar={list.sidebar} selected={list.selected} />;
}

/** The Settings list inside a workspace shell that draws its bar, title and search itself. */
export function WorkspaceSettingsList() {
  const list = useSettingsListPlacement();
  return (
    <SettingsSidebarContext value={list.sidebar ? { selected: list.selected } : null}>
      <View className="flex-1 bg-screen">
        <SettingsListContent />
      </View>
    </SettingsSidebarContext>
  );
}

function useSettingsListPlacement() {
  const sidebar = usePaneRole() === "sidebar";
  // The page open beside the list: the route right above the Settings tab's route. While
  // another tab is open this list stays mounted, hidden, and must keep showing the page Settings
  // reopens on; otherwise returning shows it unselected for a frame before the page arrives.
  const selected = useNavigationState((state) => {
    const list = state.routes.findIndex((route) => route.name === "Settings");
    return list < 0
      ? rememberedSettingsPage(currentWorkspaceSelections())
      : (state.routes[list + 1]?.name ?? null);
  });
  return { sidebar, selected };
}

function SettingsListContent() {
  const gt = useGT();
  const { savedConnectionsById } = useSavedRemoteConnections();
  return (
    <SettingsList
      connections={[environmentsRow(gt`Environments`, Object.keys(savedConnectionsById).length)]}
    />
  );
}

export function SettingsListScreen(props: {
  readonly sidebar: boolean;
  readonly selected: string | null;
}) {
  const gt = useGT();
  const workspace = useWorkspaceTabControls();
  const settingsQuery = useWorkspaceTabsSelector((state) => state.tabs.settings.query);
  const environmentMenu = useSettingsEnvironmentMenu();
  return (
    <SettingsSidebarContext value={props.sidebar ? { selected: props.selected } : null}>
      <View className="flex-1 bg-screen">
        <SettingsScreen
          title={gt({ context: "navigation tab, the More page with settings" })`More`}
          workspaceRoot={props.sidebar}
          menus={[environmentMenu]}
          search={
            workspace
              ? {
                  value: settingsQuery ?? "",
                  onChangeText: (query) =>
                    workspace.dispatch({ type: "query", tab: "settings", query }),
                  placeholder: gt`Search settings`,
                }
              : undefined
          }
        >
          <SettingsListContent />
        </SettingsScreen>
      </View>
    </SettingsSidebarContext>
  );
}

type SettingsListRow = ComponentProps<typeof SettingsRow> & { readonly id: string };

interface SettingsListSection {
  readonly title?: string;
  readonly rows: readonly SettingsListRow[];
}

function environmentsRow(label: string, count: number): SettingsListRow {
  return {
    id: "SettingsEnvironments",
    icon: "desktopcomputer",
    label,
    value: `${count}`,
    valuePosition: "trailing",
    target: "SettingsEnvironments",
  };
}

function SettingsList(props: { readonly connections: readonly SettingsListRow[] }) {
  const gt = useGT();
  const m = useMessages();
  // UIKit's scroll-edge material takes the scroll view's own color; like the chat list, match
  // the sidebar's surface so the bar doesn't darken over content at rest.
  // Grouped cards only lift off the screen surface; the drawer is as dark as they are.
  const listSurface = use(SettingsSidebarContext) ? "bg-drawer" : "bg-screen";
  const insets = useSafeAreaInsets();
  // UIKit insets the scroll view by its column's safe area, which this context can report as 0.
  const bottomSafeArea = useNativeColumnLayoutMetrics()?.safeArea.bottom ?? insets.bottom;
  const workspace = useWorkspaceTabControls();
  const query = useWorkspaceTabsSelector((state) => state.tabs.settings.query) ?? "";
  const destinations = useMoreDestinations();
  const indexSections = useSettingsIndexSections();
  const searching = query.trim() !== "";
  // At rest More leads with tiles for its pages; a search finds them among the settings rows.
  const sections = filterSettingsSections(
    [...(searching ? [{ rows: destinations }] : []), ...indexSections(props.connections)],
    query,
    m,
  );

  return (
    <View collapsable={false} className="flex-1">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className={`flex-1 ${listSurface}`}
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{
          // The workspace's clearance keeps the last row above its search field and keyboard.
          paddingBottom:
            Platform.OS === "ios"
              ? Math.max(Math.max(bottomSafeArea, 18) + 18, workspace?.bottomClearance ?? 0) -
                bottomSafeArea
              : Math.max(Math.max(insets.bottom, 18) + 18, workspace?.bottomClearance ?? 0),
        }}
      >
        {searching || destinations.length === 0 ? null : <MoreTiles destinations={destinations} />}
        {sections.length ? (
          sections.map((section, index) => (
            <SettingsSection key={section.title ?? `untitled-${index}`} title={section.title}>
              {section.rows.map(({ id, ...row }) => (
                <SettingsRow key={id} {...row} />
              ))}
            </SettingsSection>
          ))
        ) : (
          <EmptyState
            variant="plain"
            title={gt`No results`}
            detail={gt`No settings match “${{ query: query.trim() }}”.`}
          />
        )}
      </ScrollView>
    </View>
  );
}

function useSettingsIndexSections(): (
  connections: readonly SettingsListRow[],
) => SettingsListSection[] {
  const gt = useGT();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const noServerTargets = selectedTargets.length === 0;
  const plus = usePutmanPlusStatus();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const scopedProjectMembers =
    selectedProject?.members
      .map((member) => member.project)
      .filter((project) =>
        selectedTargets.some((target) => target.environmentId === project.environmentId),
      ) ?? [];
  const projectLabel =
    selectedProject && scopedProjectMembers.length > 0
      ? deriveProjectGroupLabel({
          groupKey: selectedProject.key,
          representative: scopedProjectMembers[0]!,
          members: scopedProjectMembers,
        })
      : (selectedProject?.label ?? gt`Unavailable project`);
  const page = (
    target: SettingsPageTarget,
    icon: SettingsListRow["icon"],
    label: string,
    extra?: Pick<SettingsListRow, "disabled" | "value">,
  ): SettingsListRow => ({ id: target, icon, label, target, ...extra });
  const serverPage = (target: SettingsPageTarget, icon: SettingsListRow["icon"], label: string) =>
    page(target, icon, label, { disabled: noServerTargets });
  // The same pages and groups as Settings on the Mac, minus what mobile has no setting for.
  return (connections: readonly SettingsListRow[]): SettingsListSection[] => [
    {
      rows: [
        page(
          "SettingsPutmanPlus",
          "person.crop.circle",
          gt({ context: "product name" })`PutmanPlus`,
          { value: plus.state === "signedOut" ? gt`Sign in` : plus.email },
        ),
        page("SettingsOrganization", "gearshape", gt`General`),
        page("SettingsAppearance", "paintbrush", gt`Appearance`),
        page("SettingsThreadRows", "text.alignleft", gt`Thread rows`),
        page("SettingsFollowUp", "bubble.left.and.bubble.right", gt`Chat`),
        page("SettingsAbout", "info.circle", gt`About`),
      ],
    },
    {
      title: gt`Code`,
      rows: [
        page(
          "SettingsProjectOverview",
          "folder",
          gt`Projects`,
          selectedProjectKey !== null ? { value: projectLabel } : undefined,
        ),
        serverPage(
          "SettingsEnvironmentSourceControl",
          "arrow.triangle.branch",
          gt`Source control & issues`,
        ),
      ],
    },
    {
      title: gt`Agents`,
      rows: [
        serverPage("SettingsProviderAccounts", "person.crop.circle", gt`Providers`),
        serverPage("SettingsThreads", "text.bubble", gt`Threads`),
      ],
    },
    { title: gt`Connections`, rows: connections },
    {
      title: gt`Advanced`,
      rows: [
        page("SettingsArchive", "archivebox", gt`Archive`),
        page("SettingsScheduledTasks", "clock", gt`Scheduled tasks`),
        serverPage("SettingsWorktrees", "square.on.square", gt`Worktrees`),
        page("SettingsKeyboard", "keyboard", gt`Keyboard`),
        page("SettingsVoice", "mic", gt`Voice`),
        serverPage("SettingsEnvironmentMaintenance", "arrow.clockwise", gt`Maintenance`),
        page("SettingsLabs", "flask", gt`Labs`),
      ],
    },
  ];
}

type MoreDestination = SettingsListRow & { readonly detail: string };

/** Pages More opens: the tabs the bar leaves out, then Lyd, the playbook and Server Status. */
function useMoreDestinations(): MoreDestination[] {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { layout } = useAdaptiveWorkspaceLayout();
  // The Android tablet rail has room for one more tab than the phone's bar.
  const capacity =
    Platform.OS === "android" && layout.usesSplitView
      ? NAVIGATION_BAR_CAPACITY + 1
      : NAVIGATION_BAR_CAPACITY;
  const selectTab = useSelectWorkspaceTab();
  const offersPlaybook = useEnvironments().environments.some((environment) =>
    servesPlaybook(environment.serverConfig),
  );
  const tabDetails = {
    issues: gt`From your issue trackers`,
    usage: gt`Costs and limits`,
  };
  return [
    ...overflowNavigationTabs(capacity).map((tab) => ({
      id: tab,
      icon: NAVIGATION_TAB_ICONS[tab],
      label: m(WORKSPACE_TAB_LABELS[tab]),
      detail: tabDetails[tab as keyof typeof tabDetails] ?? "",
      onPress: () => selectTab(tab),
    })),
    {
      id: "SettingsLyd",
      icon: "ellipsis.bubble",
      label: gt`Lyd`,
      detail: gt`Personal assistant`,
      onPress: () => openSettings(navigation, "SettingsLyd"),
    },
    // Only once a server says it serves the playbook; older servers would just refuse it.
    ...(offersPlaybook
      ? [
          {
            id: "SettingsPlaybook",
            icon: "books.vertical" as const,
            label: gt`Engineering Playbook`,
            detail: gt`Reviewed prompts and audits`,
            onPress: () => openSettings(navigation, "SettingsPlaybook"),
          },
        ]
      : []),
    {
      id: "SettingsServerStatus",
      icon: "server.rack",
      label: gt`Server Status`,
      detail: gt`Servers and health`,
      onPress: () => openSettings(navigation, "SettingsServerStatus"),
    },
  ];
}

function MoreTiles(props: { readonly destinations: readonly MoreDestination[] }) {
  return (
    <View className="flex-row flex-wrap gap-3">
      {props.destinations.map((destination) => (
        <Pressable
          key={destination.id}
          accessibilityRole="button"
          accessibilityLabel={destination.label}
          accessibilityHint={destination.detail || undefined}
          onPress={destination.onPress}
          className="min-w-36 grow basis-[45%] gap-1 rounded-2xl border border-border-subtle bg-grouped-card p-3.5 active:bg-row-hover"
        >
          {destination.icon ? (
            <SymbolView
              name={destination.icon}
              size={20}
              tintColorClassName="accent-primary-text"
            />
          ) : null}
          <Text className="mt-1 text-base font-t3-bold text-foreground" numberOfLines={1}>
            {destination.label}
          </Text>
          {destination.detail ? (
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {destination.detail}
            </Text>
          ) : null}
        </Pressable>
      ))}
    </View>
  );
}
