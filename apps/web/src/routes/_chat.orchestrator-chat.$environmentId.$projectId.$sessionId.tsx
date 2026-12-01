import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute(
  "/_chat/orchestrator-chat/$environmentId/$projectId/$sessionId",
)({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
