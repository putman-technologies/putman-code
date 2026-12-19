import { NAVIGATION_TAB_ORDER, isPageTab } from "./navigation-tab-order";
import { useNavigationState } from "@react-navigation/native";
import { View } from "react-native";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { PullRequestsScreen } from "../../pull-requests/PullRequestsScreen";
import { ListSearchToolbar } from "./ListSearchToolbar.android";
import { IssuesScreen } from "../../issues/IssuesScreen";
import { selectedIssueKey } from "../../issues/issueParams";
import { selectedPullRequestKey } from "../../pull-requests/pullRequestSelection";
import { AndroidHomeFabLayout } from "../../home/AndroidHomeFab";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useAndroidWorkspaceRoot } from "./AndroidWorkspaceTabsProvider";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "./WorkspaceTabsContext";
import { WorkspaceTabPanes } from "./WorkspaceTabPanes";
import { WorkspaceThreadSidebar } from "./WorkspaceThreadSidebar";
import { WorkspaceAppBarScope } from "../../../components/ui/WorkspaceAppBar.android";

/** The Home route in the sidebar column: the selected tab's list. */
export function AndroidWorkspaceSidebar() {
  const controls = useWorkspaceTabControls()!;
  const selectedTab = useWorkspaceTabsSelector((state) => state.selectedTab)!;
  const { revealPrimarySidebar, startNewTask } = useAdaptiveWorkspaceLayout();
  const selectedPullRequest = useNavigationState(selectedPullRequestKey);
  const selectedIssue = useNavigationState(selectedIssueKey);
  // More and the page tabs cover the sidebar.
  const coveredByPage =
    (useAndroidWorkspaceRoot()?.settingsOpen ?? false) || isPageTab(selectedTab);
  const context = { ...controls, bottomClearance: 16 };
  return (
    <AndroidHomeFabLayout sidebar disabled={coveredByPage} onStartNewTask={startNewTask}>
      <WorkspaceAppBarScope>
        <WorkspaceTabPanes
          tabs={NAVIGATION_TAB_ORDER}
          selected={selectedTab}
          renderTab={(tab) =>
            tab === "threads" ? (
              <WorkspaceThreadSidebar />
            ) : isPageTab(tab) ? (
              <View className="flex-1 bg-screen" />
            ) : tab === "issues" ? (
              <WorkspaceTabsContext value={context}>
                <IssuesScreen
                  sidebar
                  selectedIssueKey={selectedIssue}
                  renderFrame={(filters, list) => (
                    <View className="flex-1 bg-header">
                      <ListSearchToolbar
                        tab="issues"
                        filters={filters}
                        onRequestVisibility={revealPrimarySidebar}
                      />
                      <ScreenContent insetHorizontal>{list}</ScreenContent>
                    </View>
                  )}
                />
              </WorkspaceTabsContext>
            ) : (
              <WorkspaceTabsContext value={context}>
                <PullRequestsScreen
                  sidebar
                  selectedPullRequestKey={selectedPullRequest}
                  renderFrame={(filters, list) => (
                    <View className="flex-1 bg-header">
                      <ListSearchToolbar
                        tab="pullRequests"
                        filters={filters}
                        onRequestVisibility={revealPrimarySidebar}
                      />
                      <ScreenContent insetHorizontal>{list}</ScreenContent>
                    </View>
                  )}
                />
              </WorkspaceTabsContext>
            )
          }
        />
      </WorkspaceAppBarScope>
    </AndroidHomeFabLayout>
  );
}
