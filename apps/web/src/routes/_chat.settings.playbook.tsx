import { createFileRoute } from "@tanstack/react-router";
import { PlaybookSettingsPanel } from "../components/settings/PlaybookSettings";

export const Route = createFileRoute("/_chat/settings/playbook")({
  component: PlaybookSettingsPanel,
});
