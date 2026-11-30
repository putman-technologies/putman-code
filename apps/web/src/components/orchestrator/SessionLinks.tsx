import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { BotIcon, WorkflowIcon } from "lucide-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useEnvironment } from "../../state/environments";
import { ao } from "../../state/agentOrchestrator";
import { useSidebar } from "../ui/sidebar";

export function SessionLinks(props: { environmentId: EnvironmentId; projectId: ProjectId }) {
  const server = useEnvironment(props.environmentId);
  return server?.connection.phase === "connected" &&
    server.serverConfig?.environment.capabilities.agentOrchestratorChat ? (
    <Rows {...props} />
  ) : null;
}
function Rows({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const result = useAtomValue(ao.directory({ environmentId, input: {} }));
  const { isMobile, setOpenMobile } = useSidebar();
  if (result._tag !== "Success") return null;
  return result.value
    .filter((s) => s.projectId === projectId)
    .map((s) => {
      const Icon = s.role === "orchestrator" ? WorkflowIcon : BotIcon;
      return (
        <Link
          key={s.id}
          to="/orchestrator-chat/$environmentId/$projectId/$sessionId"
          params={{ environmentId, projectId, sessionId: s.id }}
          activeOptions={{ includeSearch: true }}
          activeProps={{ "aria-current": "page" }}
          onClick={() => {
            if (isMobile) setOpenMobile(false);
          }}
          className="ml-4 flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm text-sidebar-foreground hover:bg-sidebar-row-hover aria-[current=page]:bg-sidebar-row-hover"
        >
          <Icon aria-label={s.role} className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {s.name}
            {s.agent && (
              <small className="block truncate text-sidebar-muted-foreground">{s.agent}</small>
            )}
          </span>
          <small className="text-sidebar-muted-foreground">{s.status}</small>
        </Link>
      );
    });
}
