import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

import { NoProjectsHero } from "../components/NoProjectsHero";
import { DesktopSignInStep } from "../components/onboarding/DesktopSignInStep";
import { WelcomeStart } from "../components/onboarding/WelcomeStart";
import { WelcomePage } from "../components/onboarding/WelcomePage";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";

const decodeEnvironmentId = Schema.decodeOption(EnvironmentId);
const decodeProviderInstanceId = Schema.decodeUnknownOption(ProviderInstanceId);

export const Route = createFileRoute("/welcome")({
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  // `setup` names an agent to start setting up, as a chat banner's Set up button asks.
  validateSearch: (raw: Record<string, unknown>): { setup?: ProviderInstanceId | undefined } => ({
    setup: Option.getOrUndefined(decodeProviderInstanceId(raw.setup)),
  }),
  component: WelcomeRouteView,
});

function WelcomeRouteView() {
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const { setup: setupInstanceId } = Route.useSearch();
  const reviewProjects = hash.startsWith("projects:");
  const resumeAgents = hash.startsWith("agents:");
  // Sign-in and project import shortcuts carry the computer they were opened for.
  const resumeEnvironmentId =
    resumeAgents || reviewProjects
      ? Option.getOrUndefined(decodeEnvironmentId(hash.slice(hash.indexOf(":") + 1)))
      : undefined;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments, isReady } = useEnvironments();
  const [selectedId, setSelectedId] = useState<EnvironmentId | null>(null);
  const resumeKnown =
    resumeEnvironmentId !== undefined &&
    environments.some((environment) => environment.environmentId === resumeEnvironmentId);
  // Setup starts by choosing a computer. A shortcut names its computer, and a Set up without
  // one, such as a chat banner's, sets up this computer.
  const environmentId =
    resumeKnown && resumeEnvironmentId !== undefined
      ? resumeEnvironmentId
      : resumeEnvironmentId === undefined && setupInstanceId !== undefined
        ? primaryEnvironmentId
        : null;
  // A Set up asked for one computer never starts on another.
  const setupForEnvironment = resumeAgents && !resumeKnown ? undefined : setupInstanceId;
  // The root can remount this pending outlet after navigation; do not reopen setup.
  const isWelcomeRoute = useLocation({ select: ({ pathname }) => /^\/welcome\/?$/.test(pathname) });
  const [dismissed, setDismissed] = useState(false);
  const openNewThread = useNewThreadHandler();

  if (!isWelcomeRoute || dismissed) return <NoProjectsHero />;
  // Trust the id only once the catalog has it.
  if (!isReady && resumeEnvironmentId !== undefined) return null;
  if (environmentId === null) {
    return (
      <WelcomeStart
        environments={environments}
        catalogReady={isReady}
        primaryId={primaryEnvironmentId}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onContinue={(id) => {
          setSelectedId(id);
          void navigate({ to: "/welcome", hash: `agents:${id}`, replace: true });
        }}
        onSkip={() => navigate({ to: "/", replace: true })}
      />
    );
  }
  return (
    // Plain first-run setup only: a shortcut into one part of setup goes straight there.
    <DesktopSignInStep enabled={!reviewProjects && !resumeAgents && setupInstanceId === undefined}>
      <WelcomePage
        key={environmentId}
        environmentId={environmentId}
        reviewProjects={reviewProjects}
        setupInstanceId={setupForEnvironment}
        onBack={() => {
          setSelectedId(environmentId);
          void navigate({ to: "/welcome", hash: "", replace: true });
        }}
        onDone={async (projectRef) => {
          setDismissed(true);
          if (projectRef !== undefined) {
            await openNewThread(projectRef, { replace: true }).catch(() =>
              navigate({ to: "/", replace: true }),
            );
            return;
          }
          await navigate({ to: "/", replace: true });
        }}
      />
    </DesktopSignInStep>
  );
}
