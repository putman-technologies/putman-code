import { createFileRoute } from "@tanstack/react-router";
import { OrchestratorChatPage } from "../components/orchestrator/OrchestratorChatPage";
export const Route = createFileRoute(
  "/_chat/orchestrator-chat/$environmentId/$projectId/$sessionId",
)({
  component: OrchestratorChatPage,
});
