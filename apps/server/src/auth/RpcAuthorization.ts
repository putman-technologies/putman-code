import {
  CLIENT_GUARDED_RPC_SCOPES,
  type DeviceListInput,
  type IssueScopeRef,
  type OwnAgentMutation,
  type ShipDeployInput,
  type ProjectId,
  type ProviderInstanceId,
  type ThreadId,
  clientRpcRequiredScopes,
  containsSecretReference,
  authScopeRequiredResponse,
  AssetCreateUrlInput,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  ServerSettingsPatch,
  ProviderInstanceMutation,
  requiredScopesForServerSettingsPatch,
  requiredScopesForProjectMutation,
  ProjectMutation,
  SecretRequestAnswerInput,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthDiagnosticsReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  AuthPreviewOperateScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthTerminalOperateScope,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadLaunchInput,
  AuthTerminalReadScope,
  type AuthEnvironmentScope,
  EnvironmentAuthorizationError,
  RpcScopeAuthorization,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import { isProviderSignOutPrompt } from "../orchestration-v2/CommandPolicy.ts";
import type { PersonTargets } from "../people/People.ts";
import * as ActingMember from "../people/ActingMember.ts";
import { usableBy } from "../terminal/DraftTerminals.ts";

type WsRpc = RpcGroup.Rpcs<typeof WsRpcGroup>;
type WsRpcMethod = WsRpc["_tag"];
type WsRpcPayload<M extends WsRpcMethod> = Rpc.Payload<Rpc.ExtractTag<WsRpc, M>>;

export const RPC_REQUIRED_SCOPES = {
  ...CLIENT_GUARDED_RPC_SCOPES,
  // The library's own access list is checked again in the service on every call.
  [WS_METHODS.playbookLibrary]: AuthOrchestrationReadScope,
  [WS_METHODS.playbookWorkflow]: AuthOrchestrationReadScope,
  [WS_METHODS.playbookSetFavorite]: AuthOrchestrationReadScope,
  [WS_METHODS.playbookHistory]: AuthOrchestrationReadScope,
  [WS_METHODS.playbookFindings]: AuthOrchestrationReadScope,
  [WS_METHODS.playbookAssessments]: AuthOrchestrationReadScope,
  [WS_METHODS.playbookAssessment]: AuthOrchestrationReadScope,
  [WS_METHODS.playbookAdminOverview]: AuthOrchestrationReadScope,
  // Names only; the service adds email and shares for the owner's sessions.
  [WS_METHODS.peopleSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.helpSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.helpPost]: AuthOrchestrationOperateScope,
  [WS_METHODS.helpUntag]: AuthOrchestrationOperateScope,
  [WS_METHODS.shipSubscribe]: AuthOrchestrationReadScope,
  // Merging and deploying write to the forge, as the pull request actions do.
  [WS_METHODS.shipRecordMerge]: AuthSourceControlWriteScope,
  [WS_METHODS.shipDeploy]: AuthSourceControlWriteScope,
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.getWorkflowScript]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getNativeChildWork]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThreads]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThread]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.launchThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsMutate]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverProbe]: AuthOrchestrationReadScope,
  [WS_METHODS.serverRegisterPushDevice]: AuthOrchestrationReadScope,
  [WS_METHODS.serverUnregisterPushDevice]: AuthOrchestrationReadScope,
  [WS_METHODS.serverSendTestPush]: AuthOrchestrationReadScope,
  [WS_METHODS.serverReportDeskPresence]: AuthOrchestrationReadScope,
  [WS_METHODS.serverReportLiveActivities]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetConfig]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetNpmRelease]: AuthOrchestrationReadScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.serverUpdateProvider]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthStart]: AuthProvidersManageScope,
  [WS_METHODS.providerConsumeResetCredit]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthComplete]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewayServers]: AuthOrchestrationReadScope,
  [WS_METHODS.mcpServerIcons]: AuthOrchestrationReadScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.chatGptReconnectProfile]: AuthProvidersManageScope,
  [WS_METHODS.chatGptImportProfile]: AuthProvidersManageScope,
  [WS_METHODS.chatGptHandoffSubscribe]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthRespond]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthCancel]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthLogout]: AuthProvidersManageScope,
  // A member adds or removes only their own (MEMBER_OWN_INSTANCE_METHODS, managesOwnAgent).
  [WS_METHODS.peopleOwnAgent]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthSubscribe]: AuthProvidersManageScope,
  [WS_METHODS.providerInstallStart]: AuthProvidersManageScope,
  [WS_METHODS.providerInstallCancel]: AuthProvidersManageScope,
  [WS_METHODS.providerInstallSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.providerInstallRemove]: AuthProvidersManageScope,
  [WS_METHODS.serverUpdateServer]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverUpdateServerWithProgress]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCommitDesktopUpdate]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverUpsertKeybinding]: AuthSettingsWriteScope,
  [WS_METHODS.serverRemoveKeybinding]: AuthSettingsWriteScope,
  [WS_METHODS.serverGetStorageCleanupReport]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetDatabaseStorage]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetSettings]: AuthOrchestrationReadScope,
  [WS_METHODS.toolsList]: AuthOrchestrationReadScope,
  // Other agents' configs can name private URLs and commands; only someone who manages agents sees them.
  [WS_METHODS.toolsAgentMcpServers]: AuthProvidersManageScope,
  [WS_METHODS.peerLinksList]: AuthAccessReadScope,
  // Names only, so a client that reads threads can open a linked environment's.
  [WS_METHODS.peerLinksNames]: AuthOrchestrationReadScope,
  // A linked environment's thread is read as this one's own are.
  [WS_METHODS.peerLinksSubscribeThread]: AuthOrchestrationReadScope,
  [WS_METHODS.peerLinksThreadHistoryPage]: AuthOrchestrationReadScope,
  [WS_METHODS.peerLinksThreadItem]: AuthOrchestrationReadScope,
  // Moving a thread drives the linked environment through this one's link.
  [WS_METHODS.threadHandoffOptions]: AuthOrchestrationReadScope,
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverUpdateSettings]: AuthSettingsWriteScope,
  [WS_METHODS.serverSearchAcpRegistry]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPrepareAcpRegistryAgent]: AuthProvidersManageScope,
  [WS_METHODS.serverUninstallAcpRegistryManagedBinary]: AuthProvidersManageScope,
  [WS_METHODS.serverAcceptAcpRegistryUrlAuth]: AuthProvidersManageScope,
  [WS_METHODS.serverListAcpRegistrySessions]: AuthOrchestrationReadScope,
  [WS_METHODS.serverImportAcpRegistrySession]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverDeleteAcpRegistrySession]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverListAcpRegistryProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetProviderRuntimeModeLimits]: AuthOrchestrationReadScope,
  [WS_METHODS.serverSetAcpRegistryProvider]: AuthProvidersManageScope,
  [WS_METHODS.serverDisableAcpRegistryProvider]: AuthProvidersManageScope,
  [WS_METHODS.serverLogoutAcpRegistry]: AuthProvidersManageScope,
  [WS_METHODS.serverDiscoverSourceControl]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetTraceDiagnostics]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetProcessDiagnostics]: AuthDiagnosticsReadScope,
  // Thread load balancing reads host load, so it needs thread scope rather than diagnostics scope.
  [WS_METHODS.serverGetHostResources]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetProcessResourceHistory]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetResourceTelemetryHistory]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverRetryResourceTelemetry]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetUsageSummary]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverRefreshUsageRates]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverSignalProcess]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverReportClientActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.scheduledTasksSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsCounts]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsGet]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsAbout]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsGetDefinition]: AuthFilesystemReadScope,
  [WS_METHODS.secretsAnswerRequest]: AuthOrchestrationOperateScope,
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
  // Delivery logs hold request bodies, so they need the same scope as the URL.
  [WS_METHODS.scheduledTasksListWebhookDeliveries]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksGetWebhookDelivery]: AuthOrchestrationOperateScope,
  [WS_METHODS.cloudGetRelayClientStatus]: AuthRelayReadScope,
  [WS_METHODS.cloudInstallRelayClient]: AuthRelayWriteScope,
  [WS_METHODS.pullRequestsList]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsGitHubStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsFileOverlaps]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsListStats]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsFilterOptions]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRouting]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRoutingIdentity]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsStack]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsLinkedThreads]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesList]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesSummaries]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesComments]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesTemplates]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesLinkedThreads]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersList]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  [WS_METHODS.pullRequestsPreview]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsChecks]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReviewGuide]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsThreadComments]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsDiffFileContents]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsFilesViewed]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsChangeBreakdown]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsInvalidate]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReportState]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSubscribeRefreshes]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReviewerCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsLabelCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlLookupRepository]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlAppAccess]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlStarred]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeProjectClones]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsListEntries]: AuthFilesystemReadScope,
  [WS_METHODS.projectsListIgnoredFiles]: AuthFilesystemReadScope,
  [WS_METHODS.projectsReadFile]: AuthFilesystemReadScope,
  [WS_METHODS.projectsSearchContents]: AuthFilesystemReadScope,
  [WS_METHODS.projectsSearchEntries]: AuthFilesystemReadScope,
  [WS_METHODS.projectsWriteFile]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsEnsureScratch]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateNew]: AuthOrchestrationOperateScope,
  [WS_METHODS.shellOpenInEditor]: AuthOrchestrationOperateScope,
  [WS_METHODS.filesystemBrowse]: AuthFilesystemReadScope,
  [WS_METHODS.workspaceListFolders]: AuthFilesystemReadScope,
  // The command text comes out of a file in the project folder.
  [WS_METHODS.workspaceLayoutCommands]: AuthFilesystemReadScope,
  [WS_METHODS.workspaceScanFolders]: AuthFilesystemReadScope,
  [WS_METHODS.workspaceTaskFolder]: AuthFilesystemReadScope,
  [WS_METHODS.filesystemGetMetadata]: AuthFilesystemReadScope,
  [WS_METHODS.agentSessionsScan]: AuthOrchestrationReadScope,
  [WS_METHODS.agentSessionsImport]: AuthOrchestrationOperateScope,
  [WS_METHODS.assetsCreateUrl]: AuthOrchestrationReadScope,
  [WS_METHODS.assetsPersistChatAttachments]: AuthOrchestrationOperateScope,
  [WS_METHODS.attachmentsCreateUploadUrl]: AuthOrchestrationOperateScope,
  [WS_METHODS.attachmentsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerUploadFeedback]: AuthOrchestrationOperateScope,
  [WS_METHODS.mcpAppsCallTool]: AuthOrchestrationOperateScope,
  [WS_METHODS.mcpAppsToolInfo]: AuthOrchestrationReadScope,
  [WS_METHODS.mcpAppsReadResource]: AuthOrchestrationReadScope,
  [WS_METHODS.mcpAppsUpdateModelContext]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeVcsStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeVcsBranch]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsRefreshBranch]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeWorktreeSetup]: AuthOrchestrationReadScope,
  [WS_METHODS.worktreeSetupCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeResourceTelemetry]: AuthDiagnosticsReadScope,
  // Like serverGetHostResources: a thread's status view reads its host's load.
  [WS_METHODS.subscribeHostTelemetry]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsRefreshStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.gitResolvePullRequest]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsListRefs]: AuthOrchestrationReadScope,
  [WS_METHODS.reviewGetBranchCommits]: AuthFilesystemReadScope,
  [WS_METHODS.reviewGetDiffPreview]: AuthFilesystemReadScope,
  [WS_METHODS.reviewGetDiffFileContents]: AuthFilesystemReadScope,
  [WS_METHODS.terminalOpen]: AuthTerminalOperateScope,
  [WS_METHODS.terminalAttach]: AuthTerminalOperateScope,
  [WS_METHODS.terminalObserve]: AuthTerminalReadScope,
  [WS_METHODS.terminalWrite]: AuthTerminalOperateScope,
  [WS_METHODS.terminalResize]: AuthTerminalOperateScope,
  [WS_METHODS.terminalClear]: AuthTerminalOperateScope,
  [WS_METHODS.terminalClose]: AuthTerminalOperateScope,
  [WS_METHODS.subscribeTerminalMetadata]: AuthTerminalReadScope,
  [WS_METHODS.previewOpen]: AuthPreviewOperateScope,
  [WS_METHODS.previewResize]: AuthPreviewOperateScope,
  [WS_METHODS.previewAdjust]: AuthPreviewOperateScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  [WS_METHODS.previewList]: AuthOrchestrationReadScope,
  [WS_METHODS.previewClearProfile]: AuthPreviewOperateScope,
  [WS_METHODS.previewReportProfiles]: AuthPreviewOperateScope,
  [WS_METHODS.previewReportStatus]: AuthPreviewOperateScope,
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.subscribePreviewEvents]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeHtmlPreviewTheme]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeDiscoveredLocalServers]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceConfigure]: AuthSettingsWriteScope,
  [WS_METHODS.deviceTestHost]: AuthSettingsWriteScope,
  [WS_METHODS.deviceEasAccount]: AuthSettingsWriteScope,
  [WS_METHODS.deviceSimlockIdentity]: AuthSettingsWriteScope,
  [WS_METHODS.deviceList]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceOpen]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceClose]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceShutdown]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeDeviceState]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeServerConfig]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeServerLifecycle]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeAuthAccess]: AuthAccessReadScope,
} as const satisfies Readonly<Record<WsRpcMethod, AuthEnvironmentScope>>;

/**
 * A member session's rule for a method, on top of its scopes; the owner skips it. `any` names and
 * answers nothing of a project, `owner` is refused, `filtered` handlers narrow their own answer
 * (ws.test.ts's member fixture covers each), and a function names the ids `People.allows` checks.
 */
export type PersonRule<P> =
  | "any"
  | "owner"
  | "filtered"
  | ((payload: P) => MemberTargets | "owner");

export interface RepositoryTarget {
  readonly projectId: ProjectId;
  readonly host?: string | undefined;
  readonly repository: string;
}

/** A repository named for a thread, which must be one of the thread's project's own checkouts. */
export interface ThreadRepositoryTarget {
  readonly threadId: ThreadId;
  readonly host?: string | undefined;
  readonly repository: string;
}

/**
 * A folder a thread is to work in, in the named project or the thread's own; a call that names
 * only a folder needs it in a project shared with the member.
 */
export type FolderTarget =
  | { readonly projectId: string; readonly folder: string }
  | { readonly threadId: string; readonly folder: string }
  | { readonly folder: string };

/** What a member's call names: the ids `People.allows` checks, and what the forges check. */
export interface MemberTargets extends PersonTargets {
  /** Each must be one of its project's own checkouts, not a repository the project lends reads to. */
  readonly repositories?: ReadonlyArray<RepositoryTarget>;
  /** Each must be a tracker scope its project is bound to. */
  readonly issueScopes?: ReadonlyArray<IssueScopeRef>;
  readonly threadRepositories?: ReadonlyArray<ThreadRepositoryTarget>;
  /** Each must be its project's checkout, a folder in it, or one of its worktrees. */
  readonly folders?: ReadonlyArray<FolderTarget>;
  /** Each must be bound to the member, so a sign-in lands in their own folder. */
  readonly providerInstances?: ReadonlyArray<ProviderInstanceId>;
}

const signsInOwnInstance = (input: { readonly instanceId: ProviderInstanceId }): MemberTargets => ({
  providerInstances: [input.instanceId],
});
// Adding names no instance yet: the handler binds the new one to the member who asked.
const managesOwnAgent = (input: OwnAgentMutation): MemberTargets =>
  input.operation === "add" ? {} : { providerInstances: [input.instanceId] };

/**
 * Methods a member may call without `providers:manage`, because their rule above holds them to
 * the member's own instances.
 */
const MEMBER_OWN_INSTANCE_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.providerAuthStart,
  WS_METHODS.providerAuthComplete,
  WS_METHODS.providerAuthRespond,
  WS_METHODS.providerAuthCancel,
  WS_METHODS.providerAuthRemoveMethod,
  WS_METHODS.providerAuthLogout,
  WS_METHODS.providerAuthSubscribe,
  WS_METHODS.peopleOwnAgent,
]);

const readsThread = (input: { readonly threadId: string }): PersonTargets => ({
  threads: [input.threadId],
});
const operatesThread = (input: { readonly threadId: string }): PersonTargets => ({
  operates: [input.threadId],
});
// Deploying from a chat runs the project's workflow: the member's own thread, in its project's
// own repository.
const deploysFromThread = (input: ShipDeployInput): MemberTargets => ({
  operates: input.threadId === undefined ? [] : [input.threadId],
  projects: [input.projectId],
  repositories: [input],
});
// A client may name a thread it is about to create, as a draft's terminal does.
const startsThread = (input: { readonly threadId: string }): PersonTargets => ({
  creates: [input.threadId],
});
const readsProject = (input: { readonly projectId: string }): PersonTargets => ({
  projects: [input.projectId],
});
const readsRepository = (input: RepositoryTarget): MemberTargets => ({
  projects: [input.projectId],
  repositories: [input],
});
const readsIssueScope = (input: IssueScopeRef): MemberTargets => ({
  projects: [input.projectId],
  issueScopes: [input],
});

type Place = { readonly projectId: string } | { readonly threadId: string };
const folderOf = (place: Place, folder: string | null | undefined): Array<FolderTarget> =>
  typeof folder === "string" ? [{ ...place, folder }] : [];
const inSharedProject = (...folders: ReadonlyArray<string>): MemberTargets => ({
  folders: folders.map((folder) => ({ folder })),
});
const strategyFolder = (
  place: Place,
  strategy: { readonly type: string; readonly worktreePath?: string } | undefined,
) => folderOf(place, strategy?.type === "existing_worktree" ? strategy.worktreePath : undefined);

const commandTargets = (command: OrchestrationV2Command): MemberTargets => {
  switch (command.type) {
    case "thread.create":
      return {
        projects: [command.projectId],
        creates: [command.threadId],
        folders: [
          ...folderOf({ projectId: command.projectId }, command.worktreePath),
          ...strategyFolder(
            { projectId: command.projectId },
            command.initialMessage?.workspaceStrategy,
          ),
        ],
      };
    case "thread.metadata.update": {
      const linked = command.linkedPullRequest;
      return {
        operates: [command.threadId],
        folders: folderOf({ threadId: command.threadId }, command.worktreePath),
        // A linked pull request is read for its thread with the environment's forge sign-in.
        ...(linked === undefined || linked === null
          ? {}
          : {
              projects: [linked.projectId],
              threadRepositories: [{ threadId: command.threadId, repository: linked.repository }],
            }),
      };
    }
    // Forking is how a member continues someone else's thread as their own.
    case "thread.fork":
      return { threads: [command.sourceThreadId], creates: [command.targetThreadId] };
    case "thread.merge_back":
      return { threads: [command.sourceThreadId], operates: [command.targetThreadId] };
    case "thread.created.record":
      return { operates: [command.parentThreadId], threads: [command.targetThreadId] };
    case "delegated_task.request":
      return {
        operates: [command.parentThreadId],
        folders: strategyFolder({ threadId: command.parentThreadId }, command.workspaceStrategy),
      };
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
      return { operates: [command.parentThreadId] };
    case "message.dispatch":
      return {
        operates: [command.threadId, command.senderThreadId],
        folders:
          command.dispatchMode.type === "defer_start"
            ? strategyFolder({ threadId: command.threadId }, command.dispatchMode.workspaceStrategy)
            : [],
      };
    case "thread.issue.link":
      return {
        operates: [command.threadId],
        projects: [command.projectId],
        issueScopes: [command],
      };
    case "thread.pull-request.sync":
      return { operates: [command.threadId], projects: [command.projectId] };
    // A linked pull request is read for its thread with the environment's forge sign-in.
    case "thread.pull-request.link":
    case "thread.pull-request.watch":
      return { operates: [command.threadId], threadRepositories: [command] };
    // Clients mark a thread read as it opens; ws.ts leaves another person's read state alone.
    case "thread.visit":
    case "thread.mark-unread":
      return { threads: [command.threadId] };
    default:
      return { operates: [command.threadId] };
  }
};

export const RPC_PERSON_ACCESS = {
  [WS_METHODS.issuesList]: "filtered",
  [WS_METHODS.issuesSummaries]: readsIssueScope,
  [WS_METHODS.issuesDetail]: readsIssueScope,
  [WS_METHODS.issuesComments]: readsIssueScope,
  [WS_METHODS.issuesTemplates]: readsIssueScope,
  [WS_METHODS.issuesCandidates]: readsIssueScope,
  [WS_METHODS.issuesLinkedThreads]: "filtered",
  [WS_METHODS.issuesCreate]: readsIssueScope,
  [WS_METHODS.issuesComment]: readsIssueScope,
  [WS_METHODS.issuesUpdate]: readsIssueScope,
  [WS_METHODS.issuesSetState]: readsIssueScope,
  [WS_METHODS.issuesReact]: readsIssueScope,
  // The playbook comes from the owner's private repository and runs on the owner's credential.
  [WS_METHODS.playbookLibrary]: "owner",
  [WS_METHODS.playbookWorkflow]: "owner",
  [WS_METHODS.playbookSetFavorite]: "owner",
  [WS_METHODS.playbookRecordInsert]: "owner",
  [WS_METHODS.playbookHistory]: "owner",
  [WS_METHODS.playbookFindings]: "owner",
  [WS_METHODS.playbookSync]: "owner",
  [WS_METHODS.playbookStartAssessment]: "owner",
  [WS_METHODS.playbookAssessments]: "owner",
  [WS_METHODS.playbookAssessment]: "owner",
  [WS_METHODS.playbookCancelAssessment]: "owner",
  [WS_METHODS.playbookContinueAssessment]: "owner",
  [WS_METHODS.playbookAdminOverview]: "owner",
  [WS_METHODS.playbookConfigure]: "owner",
  [WS_METHODS.playbookProposeChange]: "owner",
  // The service answers each viewer with what it may see.
  [WS_METHODS.peopleSubscribe]: "any",
  [WS_METHODS.peopleMutate]: "owner",
  [WS_METHODS.peopleOwnAgent]: managesOwnAgent,
  // Entries on threads the member sees only.
  [WS_METHODS.helpSubscribe]: "filtered",
  // Anyone the thread is shared with may write; the service decides who may ask or tag.
  [WS_METHODS.helpPost]: readsThread,
  [WS_METHODS.helpUntag]: operatesThread,
  // Events on threads the member sees only.
  [WS_METHODS.shipSubscribe]: "filtered",
  // Their own threads; the service checks the thread's creator too.
  [WS_METHODS.shipRecordMerge]: operatesThread,
  [WS_METHODS.shipDeploy]: deploysFromThread,
  [WS_METHODS.issueTrackersList]: "filtered",
  [WS_METHODS.issueTrackersConnect]: "owner",
  [WS_METHODS.issueTrackersBindProject]: "owner",
  [WS_METHODS.guestShareCreate]: "owner",
  [WS_METHODS.serverProbe]: "any",
  [WS_METHODS.serverRegisterPushDevice]: "any",
  [WS_METHODS.serverUnregisterPushDevice]: "any",
  [WS_METHODS.serverSendTestPush]: "any",
  [WS_METHODS.serverReportDeskPresence]: "any",
  [WS_METHODS.serverReportLiveActivities]: "any",
  [WS_METHODS.serverGetConfig]: "filtered",
  [WS_METHODS.serverRefreshProviders]: "filtered",
  [WS_METHODS.toolsList]: (input) => ({ threads: [input.threadId], projects: [input.projectId] }),
  [WS_METHODS.toolsAgentMcpServers]: "owner",
  [WS_METHODS.serverUpdateProvider]: "owner",
  [WS_METHODS.providerConsumeResetCredit]: "owner",
  // A member signs in to their own instances: the sign-in lands in their folder (withPersonHomes).
  [WS_METHODS.providerAuthStart]: signsInOwnInstance,
  [WS_METHODS.providerAuthComplete]: signsInOwnInstance,
  [WS_METHODS.chatGptReconnectProfile]: "owner",
  [WS_METHODS.chatGptImportProfile]: "owner",
  [WS_METHODS.chatGptHandoffSubscribe]: "owner",
  [WS_METHODS.providerAuthRespond]: signsInOwnInstance,
  [WS_METHODS.providerAuthCancel]: signsInOwnInstance,
  [WS_METHODS.providerAuthRemoveMethod]: signsInOwnInstance,
  [WS_METHODS.providerAuthLogout]: signsInOwnInstance,
  [WS_METHODS.providerAuthSubscribe]: signsInOwnInstance,
  [WS_METHODS.providerInstallStart]: "owner",
  [WS_METHODS.providerInstallCancel]: "owner",
  [WS_METHODS.providerInstallSubscribe]: "any",
  [WS_METHODS.providerInstallRemove]: "owner",
  [WS_METHODS.serverUpdateServer]: "owner",
  [WS_METHODS.serverGetNpmRelease]: "any",
  [WS_METHODS.serverUpdateServerWithProgress]: "owner",
  [WS_METHODS.serverCommitDesktopUpdate]: "owner",
  [WS_METHODS.serverUpsertKeybinding]: "owner",
  [WS_METHODS.serverRemoveKeybinding]: "owner",
  [WS_METHODS.serverRunStorageCleanup]: "owner",
  // Storage reports size every thread and project.
  [WS_METHODS.serverGetStorageCleanupReport]: "owner",
  [WS_METHODS.serverGetDatabaseStorage]: "owner",
  [WS_METHODS.serverGetSettings]: "filtered",
  [WS_METHODS.serverReclaimDatabaseSpace]: "owner",
  [WS_METHODS.serverUpdateSettings]: "owner",
  [WS_METHODS.peerLinksList]: "owner",
  [WS_METHODS.peerLinksNames]: "owner",
  [WS_METHODS.threadHandoffOptions]: "owner",
  [WS_METHODS.threadHandoffStart]: "owner",
  [WS_METHODS.threadHandoffCancel]: "owner",
  [WS_METHODS.threadHandoffAdopt]: "owner",
  [WS_METHODS.peerLinksLink]: "owner",
  [WS_METHODS.peerLinksUnlink]: "owner",
  [WS_METHODS.peerLinksAnswerRequest]: "owner",
  [WS_METHODS.peerLinksSubscribeThread]: "owner",
  [WS_METHODS.peerLinksThreadHistoryPage]: "owner",
  [WS_METHODS.peerLinksThreadItem]: "owner",
  [WS_METHODS.peerLinksPairClient]: "owner",
  [WS_METHODS.peerLinksPairLink]: "owner",
  [WS_METHODS.serverDiscoverSourceControl]: "any",
  [WS_METHODS.serverCheckSecretSource]: "owner",
  [WS_METHODS.serverSearchAcpRegistry]: "any",
  [WS_METHODS.serverPrepareAcpRegistryAgent]: "owner",
  [WS_METHODS.serverUninstallAcpRegistryManagedBinary]: "owner",
  [WS_METHODS.serverAcceptAcpRegistryUrlAuth]: "owner",
  [WS_METHODS.serverListAcpRegistrySessions]: readsProject,
  // Imports stay the owner's.
  [WS_METHODS.serverImportAcpRegistrySession]: "owner",
  [WS_METHODS.serverDeleteAcpRegistrySession]: "owner",
  [WS_METHODS.serverListAcpRegistryProviders]: readsProject,
  [WS_METHODS.serverGetProviderRuntimeModeLimits]: "any",
  [WS_METHODS.serverSetAcpRegistryProvider]: "owner",
  [WS_METHODS.serverDisableAcpRegistryProvider]: "owner",
  [WS_METHODS.serverLogoutAcpRegistry]: "owner",
  [WS_METHODS.serverGetTraceDiagnostics]: "owner",
  [WS_METHODS.serverGetProcessDiagnostics]: "owner",
  [WS_METHODS.serverGetHostResources]: "any",
  [WS_METHODS.serverGetProcessResourceHistory]: "owner",
  [WS_METHODS.serverGetResourceTelemetryHistory]: "owner",
  [WS_METHODS.serverRetryResourceTelemetry]: "owner",
  [WS_METHODS.serverCheckOtlpEndpoint]: "owner",
  [WS_METHODS.serverListTextGeneratorModels]: "owner",
  // The triage agent reads the server's logs and database, every person's threads included.
  [WS_METHODS.serverPrepareTriage]: "owner",
  [WS_METHODS.serverGetUsageSummary]: "owner",
  [WS_METHODS.serverRefreshUsageRates]: "owner",
  [WS_METHODS.serverSignalProcess]: "owner",
  [WS_METHODS.workflowsSubscribe]: "owner",
  [WS_METHODS.workflowsCounts]: "owner",
  [WS_METHODS.workflowsGet]: "owner",
  [WS_METHODS.workflowsAbout]: "owner",
  [WS_METHODS.workflowsAnswer]: "owner",
  [WS_METHODS.workflowsResume]: "owner",
  [WS_METHODS.workflowsCancel]: "owner",
  [WS_METHODS.workflowsGetDefinition]: "owner",
  [WS_METHODS.workflowsSaveDefinition]: "owner",
  [WS_METHODS.workflowsDeleteDefinition]: "owner",
  [WS_METHODS.scheduledTasksSubscribe]: "owner",
  [WS_METHODS.scheduledTasksUpsert]: "owner",
  [WS_METHODS.scheduledTasksSetEnabled]: "owner",
  [WS_METHODS.scheduledTasksDelete]: "owner",
  [WS_METHODS.scheduledTasksRunNow]: "owner",
  [WS_METHODS.scheduledTasksRotateWebhookToken]: "owner",
  [WS_METHODS.secretsAnswerRequest]: operatesThread,
  [WS_METHODS.agentFeedbackAnswerRequest]: operatesThread,
  [WS_METHODS.scheduledTasksListWebhookDeliveries]: "owner",
  [WS_METHODS.scheduledTasksGetWebhookDelivery]: "owner",
  [WS_METHODS.serverReportClientActivity]: "any",
  [WS_METHODS.cloudGetRelayClientStatus]: "owner",
  [WS_METHODS.cloudInstallRelayClient]: "owner",
  [WS_METHODS.pullRequestsList]: "filtered",
  [WS_METHODS.pullRequestsListStats]: (input) => ({
    projects: input.refs.map((ref) => ref.projectId),
    repositories: input.refs,
  }),
  [WS_METHODS.pullRequestsFilterOptions]: "filtered",
  [WS_METHODS.pullRequestsSummary]: readsRepository,
  [WS_METHODS.pullRequestsRouting]: readsRepository,
  [WS_METHODS.pullRequestsRoutingIdentity]: "any",
  [WS_METHODS.pullRequestsStack]: readsRepository,
  [WS_METHODS.pullRequestsLinkedThreads]: "filtered",
  [WS_METHODS.pullRequestsDetail]: readsRepository,
  [WS_METHODS.pullRequestsPreview]: readsRepository,
  [WS_METHODS.pullRequestsChecks]: readsRepository,
  [WS_METHODS.pullRequestsActivity]: readsRepository,
  [WS_METHODS.pullRequestsReviewGuide]: readsRepository,
  // A guide is written by the owner's model sign-in.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: "owner",
  [WS_METHODS.pullRequestsThreadComments]: readsRepository,
  [WS_METHODS.pullRequestsDiffFileContents]: readsRepository,
  [WS_METHODS.pullRequestsFilesViewed]: readsRepository,
  [WS_METHODS.pullRequestsChangeBreakdown]: readsRepository,
  [WS_METHODS.pullRequestsSetFilesViewed]: readsRepository,
  [WS_METHODS.pullRequestsWorkflowButton]: readsRepository,
  [WS_METHODS.pullRequestsRunAction]: readsRepository,
  [WS_METHODS.pullRequestsUpdate]: readsRepository,
  [WS_METHODS.pullRequestsComment]: readsRepository,
  [WS_METHODS.pullRequestsUpdateComment]: readsRepository,
  [WS_METHODS.pullRequestsSubmitReview]: readsRepository,
  [WS_METHODS.pullRequestsReplyToThread]: readsRepository,
  [WS_METHODS.pullRequestsSetThreadResolution]: readsRepository,
  [WS_METHODS.pullRequestsSetReaction]: readsRepository,
  // Cache invalidation and refresh signals carry pull request keys, never their contents. A
  // member's name a shared project's repository, since a refresh then syncs it.
  [WS_METHODS.pullRequestsInvalidate]: (input) =>
    input.reference === undefined ? {} : readsRepository(input.reference),
  [WS_METHODS.pullRequestsReportState]: (input) => ({
    projects: [input.reference.projectId],
    repositories: [input.reference],
  }),
  [WS_METHODS.pullRequestsSubscribeRefreshes]: "filtered",
  [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: "any",
  [WS_METHODS.pullRequestsReviewerCandidates]: readsRepository,
  [WS_METHODS.pullRequestsRequestReviewers]: readsRepository,
  [WS_METHODS.pullRequestsLabelCandidates]: readsRepository,
  [WS_METHODS.pullRequestsSetLabels]: readsRepository,
  // Lookups, stars and app access go out on the owner's forge sign-in.
  [WS_METHODS.sourceControlLookupRepository]: "owner",
  // Cloning and publishing make projects and repositories, which stay the owner's.
  [WS_METHODS.sourceControlCloneRepository]: "owner",
  [WS_METHODS.sourceControlPublishRepository]: "owner",
  [WS_METHODS.sourceControlSignInStart]: "owner",
  [WS_METHODS.sourceControlSignInWait]: "owner",
  [WS_METHODS.sourceControlSignInCancel]: "owner",
  [WS_METHODS.sourceControlAppAccess]: "owner",
  [WS_METHODS.sourceControlStarred]: "owner",
  [WS_METHODS.sourceControlStar]: "owner",
  [WS_METHODS.projectCloneStart]: "owner",
  [WS_METHODS.projectCloneCancel]: "owner",
  [WS_METHODS.projectCloneRetry]: "owner",
  [WS_METHODS.subscribeProjectClones]: "filtered",
  // The environment is the filesystem boundary: a path names no project to check.
  [WS_METHODS.projectsListEntries]: "any",
  [WS_METHODS.projectsListIgnoredFiles]: "any",
  [WS_METHODS.projectsReadFile]: "any",
  [WS_METHODS.projectsSearchContents]: "any",
  [WS_METHODS.projectsGitHubStatus]: readsProject,
  [WS_METHODS.projectsFileOverlaps]: readsProject,
  [WS_METHODS.projectsSearchEntries]: "any",
  [WS_METHODS.projectsEnsureScratch]: "owner",
  [WS_METHODS.projectsCreateNew]: "owner",
  [WS_METHODS.projectsCreateFromThread]: "owner",
  [WS_METHODS.threadsMoveWorkspace]: (input) =>
    input.target.type === "project"
      ? { operates: [input.threadId], projects: [input.target.projectId] }
      : "owner",
  [WS_METHODS.projectsWriteFile]: "any",
  // Projects, their settings and scripts are the owner's.
  [WS_METHODS.projectsMutate]: "owner",
  // Opens a window on the server machine's own desktop.
  [WS_METHODS.shellOpenInEditor]: "owner",
  [WS_METHODS.filesystemBrowse]: "any",
  [WS_METHODS.workspaceListFolders]: readsProject,
  [WS_METHODS.workspaceScanFolders]: "any",
  [WS_METHODS.workspaceTaskFolder]: "any",
  [WS_METHODS.workspaceAddTaskFolderRepository]: operatesThread,
  [WS_METHODS.workspaceLayoutCommands]: readsProject,
  [WS_METHODS.workspaceApproveLayoutCommands]: readsProject,
  [WS_METHODS.filesystemGetMetadata]: "any",
  [WS_METHODS.agentSessionsScan]: "owner",
  [WS_METHODS.agentSessionsImport]: "owner",
  [WS_METHODS.assetsCreateUrl]: ({ resource }) =>
    resource._tag === "workspace-file" ||
    resource._tag === "media-file" ||
    resource._tag === "tool-output-image"
      ? { threads: [resource.threadId] }
      : {},
  [WS_METHODS.assetsPersistChatAttachments]: operatesThread,
  [WS_METHODS.attachmentsCreateUploadUrl]: "any",
  [WS_METHODS.attachmentsDelete]: "any",
  [WS_METHODS.mcpAppsCallTool]: operatesThread,
  [WS_METHODS.mcpAppsToolInfo]: readsThread,
  [WS_METHODS.mcpAppsReadResource]: readsThread,
  [WS_METHODS.mcpAppsUpdateModelContext]: operatesThread,
  [WS_METHODS.providerUploadFeedback]: operatesThread,
  [WS_METHODS.providerMcpSignInStart]: "owner",
  [WS_METHODS.providerMcpSignInComplete]: "owner",
  // The environment's gateway servers hold the owner's sign-ins.
  [WS_METHODS.mcpGatewayServers]: "filtered",
  [WS_METHODS.mcpServerIcons]: "any",
  [WS_METHODS.mcpGatewaySignInStart]: "owner",
  [WS_METHODS.mcpGatewaySignInComplete]: "owner",
  [WS_METHODS.mcpGatewaySignOut]: "owner",
  [WS_METHODS.subscribeVcsStatus]: "any",
  [WS_METHODS.subscribeVcsBranch]: "any",
  [WS_METHODS.vcsRefreshBranch]: "any",
  [WS_METHODS.subscribeWorktreeSetup]: readsThread,
  [WS_METHODS.worktreeSetupCancel]: operatesThread,
  // These name only a folder, which must be in a shared project; their fetches and pushes run on
  // the member's own Git credentials.
  [WS_METHODS.vcsPull]: (input) => inSharedProject(input.cwd),
  [WS_METHODS.vcsRefreshStatus]: "any",
  // A member's call must name the project or thread it works for, in a folder of that project.
  [WS_METHODS.gitRunStackedAction]: (input) => {
    const place: Place | undefined =
      input.threadId !== undefined
        ? { threadId: input.threadId }
        : input.projectId !== undefined
          ? { projectId: input.projectId }
          : undefined;
    return place === undefined
      ? "owner"
      : {
          operates: [input.threadId],
          projects: [input.projectId],
          folders: folderOf(place, input.cwd),
        };
  },
  [WS_METHODS.gitResolvePullRequest]: "owner",
  [WS_METHODS.gitPreparePullRequestThread]: (input) =>
    input.threadId === undefined
      ? "owner"
      : { operates: [input.threadId], folders: folderOf({ threadId: input.threadId }, input.cwd) },
  [WS_METHODS.vcsListRefs]: "any",
  [WS_METHODS.vcsCreateWorktree]: (input) => inSharedProject(input.cwd),
  [WS_METHODS.vcsRemoveWorktree]: (input) => inSharedProject(input.cwd, input.path),
  [WS_METHODS.vcsCreateRef]: (input) => inSharedProject(input.cwd),
  [WS_METHODS.vcsSwitchRef]: (input) => inSharedProject(input.cwd),
  [WS_METHODS.vcsInit]: (input) => inSharedProject(input.cwd),
  [WS_METHODS.reviewGetBranchCommits]: "any",
  [WS_METHODS.reviewGetDiffPreview]: "any",
  [WS_METHODS.reviewGetDiffFileContents]: "any",
  // A thread's terminal runs with its creator's credentials, so only they type into it.
  [WS_METHODS.terminalOpen]: startsThread,
  [WS_METHODS.terminalAttach]: startsThread,
  [WS_METHODS.terminalObserve]: readsThread,
  [WS_METHODS.terminalWrite]: startsThread,
  [WS_METHODS.terminalResize]: startsThread,
  [WS_METHODS.terminalClear]: startsThread,
  [WS_METHODS.terminalClose]: startsThread,
  [WS_METHODS.subscribeTerminalMetadata]: "filtered",
  [WS_METHODS.previewOpen]: operatesThread,
  [WS_METHODS.previewResize]: operatesThread,
  [WS_METHODS.previewAdjust]: operatesThread,
  [WS_METHODS.previewClose]: operatesThread,
  [WS_METHODS.previewList]: readsThread,
  [WS_METHODS.previewClearProfile]: "any",
  [WS_METHODS.previewReportProfiles]: "any",
  [WS_METHODS.previewReportStatus]: operatesThread,
  [WS_METHODS.subscribePreviewEvents]: "filtered",
  [WS_METHODS.subscribeHtmlPreviewTheme]: readsThread,
  // Stopping a dev server reaches any process the owner runs.
  [WS_METHODS.previewStopLocalServer]: "owner",
  [WS_METHODS.subscribeDiscoveredLocalServers]: "filtered",
  [WS_METHODS.deviceConfigure]: "owner",
  // Devices and simulators are the owner's machines.
  [WS_METHODS.deviceList]: "owner",
  [WS_METHODS.deviceTestHost]: "owner",
  [WS_METHODS.deviceEasAccount]: "owner",
  [WS_METHODS.deviceSimlockIdentity]: "owner",
  [WS_METHODS.deviceOpen]: "owner",
  [WS_METHODS.deviceClose]: "owner",
  [WS_METHODS.deviceShutdown]: "owner",
  [WS_METHODS.deviceDetail]: "owner",
  [WS_METHODS.deviceAction]: "owner",
  [WS_METHODS.subscribeDeviceState]: "owner",
  [WS_METHODS.subscribeServerConfig]: "filtered",
  [WS_METHODS.subscribeServerLifecycle]: "any",
  // The machine's CPU, memory, disk and network load name no project.
  [WS_METHODS.subscribeHostTelemetry]: "any",
  [WS_METHODS.subscribeAuthAccess]: "owner",
  [WS_METHODS.subscribeResourceTelemetry]: "owner",
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: commandTargets,
  [ORCHESTRATION_V2_WS_METHODS.getWorkflowScript]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.getNativeChildWork]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: operatesThread,
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: operatesThread,
  [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.searchThreads]: "filtered",
  [ORCHESTRATION_V2_WS_METHODS.searchThread]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: "filtered",
  [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: "filtered",
  [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: "filtered",
  [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: "filtered",
  [ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds]: "filtered",
  [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: "filtered",
  [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.launchThread]: (input) => ({
    projects: [input.projectId],
    creates: [input.threadId],
    folders: strategyFolder({ projectId: input.projectId }, input.workspaceStrategy),
  }),
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: "filtered",
  // Checked here at the start; the handler ends the stream when the thread leaves the member's view.
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: readsThread,
  [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: readsThread,
} as const satisfies { readonly [M in WsRpcMethod]: PersonRule<WsRpcPayload<M>> };

/** A member session's check of the ids a call names, bound to that person. */
export interface MemberAccess {
  readonly acting: ActingMember.ActingMember;
  readonly allows: (targets: PersonTargets) => Effect.Effect<boolean>;
  /** Absent refuses every call that names a repository. */
  readonly servesRepository?: (target: RepositoryTarget) => Effect.Effect<boolean>;
  /** Absent refuses every call that names an issue tracker scope. */
  readonly servesIssueScope?: (target: IssueScopeRef) => Effect.Effect<boolean>;
  /** Absent refuses every call that names a repository for a thread. */
  readonly servesThreadRepository?: (target: ThreadRepositoryTarget) => Effect.Effect<boolean>;
  /** Absent refuses every call that names a folder for a thread. */
  readonly servesFolder?: (target: FolderTarget) => Effect.Effect<boolean>;
  /** Absent refuses every call that names a provider instance. */
  readonly ownsProviderInstance?: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>;
}

const memberOwnerOnlyError = () =>
  new EnvironmentAuthorizationError({
    message: "Only the environment's owner can do this.",
    ...authScopeRequiredResponse(AuthAccessWriteScope),
  });

// One answer for missing and unshared, so a member cannot probe for what exists.
export const memberNotSharedError = () =>
  new EnvironmentAuthorizationError({
    message: "This is not shared with you, or it does not exist.",
    ...authScopeRequiredResponse(AuthAccessWriteScope),
  });

// Runs on every member call inside the RPC's own span.
const authorizeMember = Effect.fnUntraced(function* (
  member: MemberAccess,
  method: string,
  payload: unknown,
) {
  const rule = (
    Object.hasOwn(RPC_PERSON_ACCESS, method) ? RPC_PERSON_ACCESS[method as WsRpcMethod] : undefined
  ) as PersonRule<unknown> | undefined;
  if (rule === "any" || rule === "filtered") return;
  const targets = rule === undefined || rule === "owner" ? "owner" : rule(payload);
  if (targets === "owner") return yield* memberOwnerOnlyError();
  if (!(yield* member.allows(targets))) return yield* memberNotSharedError();
  // A thread not created yet may already have terminals, which run as whoever opened them.
  for (const threadId of targets.creates ?? []) {
    if (threadId !== undefined && !(yield* usableBy(threadId, member.acting.personId))) {
      return yield* memberNotSharedError();
    }
  }
  const all = <T>(
    items: ReadonlyArray<T> | undefined,
    check?: (item: T) => Effect.Effect<boolean>,
  ) =>
    items === undefined || items.length === 0
      ? Effect.succeed(true)
      : check === undefined
        ? Effect.succeed(false)
        : Effect.forEach(items, check).pipe(Effect.map((answers) => answers.every(Boolean)));
  if (
    !(yield* all(targets.repositories, member.servesRepository)) ||
    !(yield* all(targets.issueScopes, member.servesIssueScope)) ||
    !(yield* all(targets.threadRepositories, member.servesThreadRepository)) ||
    !(yield* all(targets.folders, member.servesFolder)) ||
    !(yield* all(targets.providerInstances, member.ownsProviderInstance))
  ) {
    return yield* memberNotSharedError();
  }
});

/**
 * The owner may call everything, but reads a member's thread only once tagged in it and never acts
 * in one. Owner-only methods have no targets, so a local thread they name is checked here.
 */
const authorizeOwner = Effect.fnUntraced(function* (
  allows: (targets: PersonTargets) => Effect.Effect<boolean>,
  method: string,
  payload: unknown,
) {
  const rule = (
    Object.hasOwn(RPC_PERSON_ACCESS, method) ? RPC_PERSON_ACCESS[method as WsRpcMethod] : undefined
  ) as PersonRule<unknown> | undefined;
  if (rule === undefined || rule === "any" || rule === "filtered") return;
  const targets = rule === "owner" ? "owner" : rule(payload);
  const named =
    targets !== "owner"
      ? { threads: targets.threads, operates: targets.operates, creates: targets.creates }
      : Predicate.hasProperty(payload, "threadId") && typeof payload.threadId === "string"
        ? { operates: [payload.threadId] }
        : {};
  const ids = [named.threads, named.operates, named.creates].flatMap((list) => list ?? []);
  if (ids.every((id) => id === undefined)) return;
  const defined = Object.fromEntries(
    Object.entries(named).filter(([, list]) => list !== undefined),
  ) as PersonTargets;
  if (!(yield* allows(defined))) return yield* memberNotSharedError();
});

export function requiredScopeForRpcMethod(method: string): AuthEnvironmentScope {
  if (!Object.hasOwn(RPC_REQUIRED_SCOPES, method)) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  const requiredScope = RPC_REQUIRED_SCOPES[method as WsRpcMethod];
  if (requiredScope === undefined) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  return requiredScope;
}

export const rpcAuthorizationError = (requiredScope: AuthEnvironmentScope) =>
  new EnvironmentAuthorizationError({
    message: `The authenticated token is missing required scope: ${requiredScope}.`,
    ...authScopeRequiredResponse(requiredScope),
  });

const SettingsUpdate = Schema.Struct({
  patch: ServerSettingsPatch,
  providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
});
// Middleware receives the payload already decoded, so it is checked against the decoded shape.
const decodeSettingsUpdate = Schema.decodeUnknownSync(Schema.toType(SettingsUpdate));

const requiredScopesForSettingsUpdate = (payload: unknown) => {
  const input = decodeSettingsUpdate(payload);
  const scopes = requiredScopesForServerSettingsPatch(input.patch);
  if (input.providerInstanceMutation === undefined) return scopes;
  return Object.values(input.patch).every((value) => value === undefined)
    ? [AuthProvidersManageScope]
    : [...new Set([...scopes, AuthProvidersManageScope])];
};

const decodeProjectMutation = Schema.decodeUnknownSync(ProjectMutation);
const decodeAssetCreateUrlInput = Schema.decodeUnknownSync(AssetCreateUrlInput);
const decodeSecretRequestAnswer = Schema.decodeUnknownSync(SecretRequestAnswerInput);

/**
 * A queued edit that omits `attachments` keeps the queued ones, which a payload cannot show;
 * ThreadMessageIntake.dispatchCommand decides that case.
 */
const sendsProviderSignOutPrompt = (method: string, payload: unknown): boolean => {
  if (method === ORCHESTRATION_V2_WS_METHODS.launchThread) {
    const message = (payload as OrchestrationV2ThreadLaunchInput).initialMessage;
    return message !== undefined && isProviderSignOutPrompt(message);
  }
  if (method !== ORCHESTRATION_V2_WS_METHODS.dispatchCommand) return false;
  const command = payload as OrchestrationV2Command;
  switch (command.type) {
    case "message.dispatch":
      return isProviderSignOutPrompt(command);
    case "queued-run.edit":
      return (
        command.attachments !== undefined &&
        isProviderSignOutPrompt({ text: command.text, attachments: command.attachments })
      );
    case "delegated_task.request":
      return isProviderSignOutPrompt({ text: command.task, attachments: [] });
    default:
      return false;
  }
};

const requiredScopesForRpcCall = (
  method: string,
  payload: unknown,
): ReadonlyArray<AuthEnvironmentScope> => {
  if (method === WS_METHODS.serverRetryResourceTelemetry) {
    return [AuthEnvironmentMaintainScope, AuthDiagnosticsReadScope];
  }
  if (method === WS_METHODS.assetsCreateUrl) {
    const { resource } = decodeAssetCreateUrlInput(payload);
    return [
      resource._tag === "workspace-file" ||
      resource._tag === "media-file" ||
      resource._tag === "draft-workspace-file" ||
      (resource._tag === "native-app-icon" && resource.app._tag === "app-path")
        ? AuthFilesystemReadScope
        : AuthOrchestrationReadScope,
    ];
  }
  if (method === WS_METHODS.serverUpdateSettings) return requiredScopesForSettingsUpdate(payload);
  // These send the credential they are given to a URL the caller names, as a saved setting would.
  if (
    (method === WS_METHODS.deviceSimlockIdentity ||
      method === WS_METHODS.deviceEasAccount ||
      method === WS_METHODS.serverListTextGeneratorModels) &&
    containsSecretReference(payload)
  ) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  // A reference answer has the server read a secret the caller names, as a saved reference does.
  // Typed values can use any field names, so the answer's type decides, not its shape.
  if (
    method === WS_METHODS.secretsAnswerRequest &&
    decodeSecretRequestAnswer(payload).answer.type === "reference"
  ) {
    return [AuthOrchestrationOperateScope, AuthProvidersManageScope];
  }
  if (method === WS_METHODS.projectsMutate) {
    return requiredScopesForProjectMutation(decodeProjectMutation(payload));
  }
  const guarded = clientRpcRequiredScopes(method, payload);
  const scopes = guarded.length > 0 ? guarded : [requiredScopeForRpcMethod(method)];
  return sendsProviderSignOutPrompt(method, payload)
    ? [...scopes, AuthProvidersManageScope]
    : scopes;
};

/**
 * `onAuthorized` runs once after an authorized request succeeds; for a stream
 * RPC, that is when the stream completes. Every RPC passes through here, so it
 * is the one place to observe requests without wrapping each handler. `member`
 * is set only for a member's session; `ownerAllows` keeps the owner's out of private threads.
 */
export const layer = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  onAuthorized?: (method: string, payload: unknown) => Effect.Effect<void>,
  member?: MemberAccess,
  ownerAllows?: (targets: PersonTargets) => Effect.Effect<boolean>,
) =>
  Layer.succeed(RpcScopeAuthorization)((effect, { rpc, payload }) => {
    const requiredScopes = requiredScopesForRpcCall(rpc._tag, payload);
    const memberOwnInstance = member !== undefined && MEMBER_OWN_INSTANCE_METHODS.has(rpc._tag);
    const requiredScope = requiredScopes.find(
      (scope) =>
        !scopes.includes(scope) && !(memberOwnInstance && scope === AuthProvidersManageScope),
    );
    if (requiredScope !== undefined) return Effect.fail(rpcAuthorizationError(requiredScope));
    const authorized =
      onAuthorized === undefined
        ? effect
        : Effect.tap(effect, () => onAuthorized(rpc._tag, payload));
    if (member === undefined) {
      return ownerAllows === undefined
        ? authorized
        : Effect.andThen(authorizeOwner(ownerAllows, rpc._tag, payload), authorized);
    }
    return Effect.andThen(
      authorizeMember(member, rpc._tag, payload),
      Effect.provideService(authorized, ActingMember.ActingMember, member.acting),
    );
  });

/** Retrying can install or restart tools even though ordinary listing is readable. */
export const requiredScopeForDeviceList = (input: DeviceListInput): AuthEnvironmentScope =>
  input.retryHostId || input.updateTool
    ? AuthOrchestrationOperateScope
    : AuthOrchestrationReadScope;
