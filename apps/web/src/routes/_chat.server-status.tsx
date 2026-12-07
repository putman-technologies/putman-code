import { createFileRoute } from "@tanstack/react-router";
import { ServerStatusPage } from "../components/ServerStatusPage";
export const Route = createFileRoute("/_chat/server-status")({ component: ServerStatusPage });
