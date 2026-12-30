import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RuntimeMode,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ActivityIcon, ChevronRightIcon, FlameIcon, type LucideIcon } from "lucide-react";

import { StatusAccessCard } from "./StatusAccessCard";
import { StatusCrewCard, type StatusCrewCoordinator } from "./StatusCrewCard";
import { StatusPeopleCard } from "./StatusPeopleCard";
import { StatusServerCard } from "./StatusServerCard";

export interface ThreadStatusPanelAccess {
  readonly runtimeMode: RuntimeMode;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly cwd: string | null;
  readonly onRuntimeModeChange: (mode: RuntimeMode) => void;
}

/**
 * The thread's status at a glance, in the right panel's pinned Status tab: who works on it, how
 * freely, on which machine and with whom. Two columns once the panel is wide enough.
 */
export function ThreadStatusPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly projectId: ProjectId | null;
  readonly coordinator: StatusCrewCoordinator;
  readonly parentWorktreePath: string | null;
  readonly onOpenSubagents: (() => void) | null;
  readonly access: ThreadStatusPanelAccess;
  /** Links to other screens; a popped-out window has only its thread, so it leaves them out. */
  readonly showLinks: boolean;
}) {
  const gt = useGT();
  return (
    <div
      aria-label={gt`Thread status`}
      role="region"
      data-thread-status-panel
      className="@container/status min-h-0 flex-1 overflow-y-auto"
    >
      <div className="grid grid-cols-1 gap-x-6 gap-y-5 px-4 pt-3 pb-5 @xl/status:grid-cols-2 @xl/status:px-5">
        <StatusCrewCard
          threadRef={props.threadRef}
          coordinator={props.coordinator}
          parentWorktreePath={props.parentWorktreePath}
          onOpenSubagents={props.onOpenSubagents}
        />
        <StatusAccessCard
          environmentId={props.environmentId}
          runtimeMode={props.access.runtimeMode}
          supportedRuntimeModes={props.access.supportedRuntimeModes}
          instanceId={props.access.instanceId}
          cwd={props.access.cwd}
          onRuntimeModeChange={props.access.onRuntimeModeChange}
        />
        <StatusServerCard key={props.environmentId} environmentId={props.environmentId} />
        {props.projectId !== null ? (
          <StatusPeopleCard environmentId={props.environmentId} projectId={props.projectId} />
        ) : null}
        {props.showLinks ? (
          <nav aria-label={gt`More`} className="flex flex-col @xl/status:col-span-2">
            <StatusLink to="/usage" icon={FlameIcon} label={gt`Usage`} />
            <StatusLink to="/server-status" icon={ActivityIcon} label={gt`Activity`} />
          </nav>
        ) : null}
      </div>
    </div>
  );
}

function StatusLink(props: {
  readonly to: "/usage" | "/server-status";
  readonly icon: LucideIcon;
  readonly label: string;
}) {
  const Icon = props.icon;
  return (
    <Link
      to={props.to}
      className="flex min-w-0 items-center gap-2.5 rounded-lg px-1 py-1.75 text-sm text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
    </Link>
  );
}
