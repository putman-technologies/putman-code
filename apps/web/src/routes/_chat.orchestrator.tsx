import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/orchestrator")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
