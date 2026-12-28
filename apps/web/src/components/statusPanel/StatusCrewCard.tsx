import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
} from "@t3tools/client-runtime/state/subagent-display";
import { promptTitle } from "@t3tools/client-runtime/state/subagentRuntime";
import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef, ServerProvider } from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { BotIcon, ChevronRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import {
  useDescendantSubagentShells,
  useHiddenThreadKeys,
  useQuietThreadProjection,
  useReopenedRemoteTasks,
} from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { EnvironmentSubagentAvatar } from "../chat/V2LifecycleRow";
import { crewWhere, crewWorkers, type CrewWhere } from "./crew.logic";
import { StatusPanelParts } from "./StatusPanelParts";

const SHOWN_WORKERS = 4;

const ROW_CLASS =
  "flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg p-2 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export interface StatusCrewCoordinator {
  readonly provider: ProviderInstanceEntry | null;
  readonly modelLabel: string;
  readonly effortLabel: string | null;
  readonly working: boolean;
}

/** The thread's coordinator model and the workers it started, each with its state and place. */
export function StatusCrewCard(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly coordinator: StatusCrewCoordinator;
  readonly parentWorktreePath: string | null;
  readonly onOpenSubagents: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  // The chat view already follows these for its Subagents tab, so the card adds no subscription.
  const projection = useQuietThreadProjection(props.threadRef)?.projection ?? null;
  const shells = useDescendantSubagentShells(props.threadRef);
  const reopenedRemoteTasks = useReopenedRemoteTasks(props.threadRef);
  const hiddenKeys = useHiddenThreadKeys();
  const providersByEnvironment = useEnvironmentProviders();
  const threadRef = props.threadRef;
  const overview =
    threadRef === null
      ? null
      : deriveThreadSubagentsOverview({
          currentThreadId: threadRef.threadId,
          projection,
          shells,
          reopenedRemoteTaskIds: reopenedRemoteTasks,
          isThreadHidden: (threadId) =>
            hiddenKeys.has(threadKey({ environmentId: threadRef.environmentId, threadId })),
          resolve: m,
        });
  const { shown, hiddenCount } = crewWorkers(overview?.rows ?? [], SHOWN_WORKERS);
  const directCount = shown.length + hiddenCount;
  const agentCount = directCount + 1;
  const { coordinator } = props;
  const coordinatorRole =
    directCount > 0
      ? coordinator.working
        ? gt`Coordinator · working`
        : gt`Coordinator`
      : coordinator.working
        ? gt`Working on this thread`
        : gt`Runs this thread`;
  const describeWhere = (where: CrewWhere) =>
    where.kind === "remote"
      ? gt`on ${{ machine: where.label }}`
      : where.kind === "worktree"
        ? gt`in a worktree`
        : gt`in this checkout`;

  return (
    <StatusPanelParts.Section aria-labelledby="status-crew-heading">
      <StatusPanelParts.Heading
        id="status-crew-heading"
        title={gt`Crew`}
        detail={gt`${plural(
          { count: agentCount },
          {
            one: part`${{ count: agentCount }} agent`,
            other: part`${{ count: agentCount }} agents`,
          },
        )}`}
      />
      <div className="flex flex-col">
        <div className="flex min-w-0 items-center gap-2.5 p-2">
          <StatusPanelParts.Tile>
            {coordinator.provider ? (
              <ProviderInstanceIcon
                driverKind={coordinator.provider.driverKind}
                displayName={coordinator.provider.displayName}
                accentColor={coordinator.provider.accentColor}
                acpRegistryAgentId={coordinator.provider.acpRegistryAgentId}
                acpRegistryIconUrl={coordinator.provider.acpRegistryIconUrl}
                className="size-4"
                iconClassName="size-4"
              />
            ) : (
              <BotIcon className="size-4 text-muted-foreground" />
            )}
          </StatusPanelParts.Tile>
          <StatusPanelParts.RowText
            title={
              coordinator.effortLabel === null
                ? coordinator.modelLabel
                : `${coordinator.modelLabel} · ${coordinator.effortLabel}`
            }
            detail={coordinatorRole}
          />
          {coordinator.working ? <WorkingDot label={gt`Working`} /> : null}
        </div>
        {threadRef !== null
          ? shown.map((row) => (
              <CrewWorkerRow
                key={row.key}
                row={row}
                threadRef={threadRef}
                providers={providersByEnvironment.get(
                  row.subagent?.remoteChild?.environmentId ?? threadRef.environmentId,
                )}
                where={describeWhere(crewWhere(row, props.parentWorktreePath))}
                onOpen={props.onOpenSubagents}
              />
            ))
          : null}
        {hiddenCount > 0 && props.onOpenSubagents ? (
          <button
            type="button"
            className={cn(ROW_CLASS, "py-1.5 text-xs text-muted-foreground")}
            onClick={props.onOpenSubagents}
          >
            <span className="min-w-0 flex-1 truncate">
              {gt`${plural(
                { count: hiddenCount },
                {
                  one: part`${{ count: hiddenCount }} more worker`,
                  other: part`${{ count: hiddenCount }} more workers`,
                },
              )}`}
            </span>
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
          </button>
        ) : null}
      </div>
    </StatusPanelParts.Section>
  );
}

function CrewWorkerRow(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly threadRef: ScopedThreadRef;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly where: string;
  readonly onOpen: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row } = props;
  const { subagent, childShell } = row;
  const title = formatSubagentDisplayTitle(
    childShell?.title?.trim() ||
      subagent?.title?.trim() ||
      (subagent && subagent.prompt.trim().length > 0 ? promptTitle(subagent.prompt) : null) ||
      gt`Worker`,
  );
  const childSelection =
    subagent?.origin === "app_owned" ? childShell?.modelSelection : subagent?.modelSelection;
  const providerInstanceId =
    childSelection?.instanceId ?? subagent?.providerInstanceId ?? childShell?.providerInstanceId;
  const provider = props.providers?.find((entry) => entry.instanceId === providerInstanceId);
  const metadata = resolveSubagentMetadata(
    {
      model: subagent?.model ?? null,
      modelSelection: childSelection ?? childShell?.modelSelection,
      provider,
    },
    m,
  );
  const modelLabel = metadata.modelSlug !== null ? metadata.modelLabel : null;
  const status = row.active ? gt`Working` : threadRelationshipStatusLabel(row.status, m);
  const detail = [modelLabel, props.where].filter((part) => part !== null).join(" · ");
  const body = (
    <>
      <StatusPanelParts.Tile>
        {providerInstanceId ? (
          <EnvironmentSubagentAvatar
            environmentId={props.threadRef.environmentId}
            providerInstanceId={providerInstanceId}
            driver={provider?.driver ?? subagent?.driver}
            remote={subagent?.remoteChild}
            plain
          />
        ) : (
          <BotIcon className="size-4 text-muted-foreground" />
        )}
      </StatusPanelParts.Tile>
      <StatusPanelParts.RowText title={title} detail={detail} />
      {row.active ? (
        <WorkingDot label={status} />
      ) : (
        <span
          className={cn(
            "shrink-0 text-2xs",
            row.status === "failed" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {status}
        </span>
      )}
    </>
  );
  return props.onOpen ? (
    <button
      type="button"
      className={ROW_CLASS}
      onClick={props.onOpen}
      aria-label={gt`${{ title }}, ${{ status }}. Open subagents`}
    >
      {body}
    </button>
  ) : (
    <div className="flex min-w-0 items-center gap-2.5 p-2">{body}</div>
  );
}

/** The ember dot the sidebar and crew use for an agent at work. Static: no repainting animation. */
export function WorkingDot({ label }: { readonly label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      className="size-1.75 shrink-0 rounded-full bg-primary ring-3 ring-primary/15"
    />
  );
}
