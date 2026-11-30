import { Link } from "@tanstack/react-router";
import { ao } from "../../state/agentOrchestrator";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  WS_METHODS,
  type AgentOrchestratorAction,
  type AgentOrchestratorChoice,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { RefreshCwIcon, WorkflowIcon } from "lucide-react";
import { useContext, useRef, useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { isElectron } from "../../env";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

import { OrchestratorModelPicker } from "./OrchestratorModelPicker";

const overview = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "ao:overview",
  tag: WS_METHODS.agentOrchestratorOverview,
  staleTimeMs: 0,
});
const act = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "ao:act",
  tag: WS_METHODS.agentOrchestratorAct,
});
const projectKey = (p: EnvironmentProject) => JSON.stringify([p.environmentId, p.id]);
const setupGuide =
  "https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.15.8/docs/self-hosted-remote.md";

export default function OrchestratorPage() {
  const gt = useGT();
  const projects = useProjects().filter((p) => !p.isScratch);
  const { environments } = useEnvironments();
  const [selected, select] = useState("");
  const project = projects.find((p) => projectKey(p) === selected) ?? projects[0];
  return (
    <SidebarInset aria-label={gt("Orchestrator")} className="h-dvh min-w-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <WorkflowIcon className="size-4" />
        <h1 className="text-sm font-semibold">{gt("Orchestrator")}</h1>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto grid max-w-3xl gap-7 px-5 py-8 sm:px-8">
          {project ? (
            <>
              <label className="grid gap-2 text-sm font-medium">
                {gt("Project")}
                <select
                  value={projectKey(project)}
                  onChange={(e) => select(e.target.value)}
                  className="rounded-lg border bg-background px-3 py-2"
                >
                  {projects.map((p) => (
                    <option key={projectKey(p)} value={projectKey(p)}>
                      {[
                        p.title,
                        environments.find((e) => e.environmentId === p.environmentId)?.label,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </option>
                  ))}
                </select>
              </label>
              {environments.find((e) => e.environmentId === project.environmentId)?.serverConfig
                ?.environment.capabilities.agentOrchestrator ? (
                <Sessions key={projectKey(project)} project={project} />
              ) : (
                <p>
                  {gt(
                    "Connect to a PutmanCode server with Agent Orchestrator support to open this project.",
                  )}
                </p>
              )}
            </>
          ) : (
            <p>{gt("Add a project to start an orchestrator session.")}</p>
          )}
        </div>
      </div>
    </SidebarInset>
  );
}

function Sessions({ project }: { project: EnvironmentProject }) {
  const { environments } = useEnvironments();
  const supportsControls = environments.find((e) => e.environmentId === project.environmentId)
    ?.serverConfig?.environment.capabilities.agentOrchestratorControls;
  const [choice, setChoice] = useState<AgentOrchestratorChoice>();
  const supportsChat = environments.find((e) => e.environmentId === project.environmentId)
    ?.serverConfig?.environment.capabilities.agentOrchestratorChat;
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const target = { environmentId: project.environmentId, input: { projectId: project.id } };
  const atom = overview(target);
  const result = useAtomValue(atom);
  const execute = useAtomCommand(act, { reportFailure: false });
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const [feedback, setFeedback] = useState("");
  const [uncertain, setUncertain] = useState<{
    name: string;
    previous: ReadonlySet<string>;
  } | null>(null);
  const sessions = result._tag === "Success" ? result.value.sessions : [];
  const appeared =
    uncertain &&
    sessions.find(
      (s) =>
        s.role === "orchestrator" && s.name === uncertain.name && !uncertain.previous.has(s.id),
    );
  async function submit(action: AgentOrchestratorAction) {
    if (locked.current) return;
    locked.current = true;
    setUncertain(null);
    setPending(true);
    setFeedback("");
    try {
      const reply = await execute({ ...target, input: { ...target.input, action } });
      if (reply._tag === "Failure") throw squashAtomCommandFailure(reply);
      if (action.kind === "start") {
        setName("");
        setBrief("");
      }
    } catch (error) {
      if (action.kind === "start")
        setUncertain({ name: action.name.trim(), previous: new Set(sessions.map((s) => s.id)) });
      setFeedback(
        error instanceof Error
          ? error.message
          : gt("The request failed. Refresh sessions before retrying."),
      );
    } finally {
      locked.current = false;
      setPending(false);
      registry.refresh(atom);
      if (supportsChat)
        registry.refresh(ao.directory({ environmentId: project.environmentId, input: {} }));
    }
  }
  const error = result._tag === "Failure" ? squashAtomCommandFailure(result) : undefined;
  return (
    <>
      <section className="grid gap-3" aria-label={gt("Sessions")}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xl font-medium tracking-tight">{gt("Sessions")}</h2>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => registry.refresh(atom)}
            disabled={pending}
          >
            <RefreshCwIcon className="size-3.5" />
            {gt("Refresh")}
          </Button>
        </div>
        {result._tag === "Initial" ? (
          <p role="status">{gt("Loading sessions…")}</p>
        ) : result._tag === "Failure" ? (
          <div role="alert" className="space-y-2 text-sm">
            <p>
              {error instanceof Error
                ? error.message
                : gt("Check the server connection and PutmanCode version.")}
            </p>
            <a href={setupGuide} target="_blank" rel="noreferrer" className="underline">
              {gt("Server setup guide")}
            </a>
          </div>
        ) : !result.value.registered ? (
          <div className="grid justify-items-start gap-3 rounded-xl border p-4">
            <p className="text-sm">
              {gt("Register this repository with Agent Orchestrator on its server.")}
            </p>
            <Button disabled={pending} onClick={() => void submit({ kind: "register" })}>
              {gt("Register project")}
            </Button>
          </div>
        ) : result.value.sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {gt("No active sessions in this project.")}
          </p>
        ) : (
          <ul className="divide-y rounded-xl border px-4">
            {result.value.sessions.map((s) => (
              <li key={s.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="break-words font-medium">
                    {supportsChat ? (
                      <Link
                        className="hover:underline"
                        to="/orchestrator-chat/$environmentId/$projectId/$sessionId"
                        params={{
                          environmentId: project.environmentId,
                          projectId: project.id,
                          sessionId: s.id,
                        }}
                      >
                        {s.name}
                      </Link>
                    ) : (
                      s.name
                    )}
                  </p>
                  {s.pullRequests.map((pr) => (
                    <p key={pr.number} className="text-xs text-muted-foreground">
                      {["PR #" + pr.number, pr.ci, pr.review].filter(Boolean).join(" · ")}
                    </p>
                  ))}
                  <p className="break-all text-xs text-muted-foreground">
                    {[s.role, s.branch].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <span className="rounded-full bg-muted px-2 py-1 text-xs">{s.status}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {appeared && (
        <p role="status" className="text-sm">
          {gt(
            "A new session named {name} appeared. Open its conversation to check the task brief.",
            { name: appeared.name },
          )}
        </p>
      )}
      {!appeared && feedback && (
        <p role="alert" className="text-sm text-destructive">
          {feedback}
        </p>
      )}
      {result._tag === "Success" && result.value.registered && (
        <form
          className="grid gap-4 border-t pt-5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit({
              kind: "start",
              name,
              prompt: brief,
              ...(supportsControls && choice ? { choice } : {}),
            });
          }}
        >
          <h2 className="text-xl font-medium tracking-tight">{gt("New orchestrator session")}</h2>
          <label className="grid gap-1.5 text-sm">
            {gt("Session name")}
            <Input
              required
              maxLength={100}
              value={name}
              disabled={pending}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            {gt("Task brief")}
            <Textarea
              required
              maxLength={8000}
              rows={4}
              value={brief}
              disabled={pending}
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>
          {supportsControls && (
            <div>
              <OrchestratorModelPicker
                project={project}
                {...(choice ? { choice } : {})}
                disabled={pending}
                onChoose={setChoice}
              />
            </div>
          )}
          <Button
            type="submit"
            className="justify-self-start"
            disabled={
              pending ||
              Boolean(appeared && name.trim() === appeared.name) ||
              !name.trim() ||
              !brief.trim()
            }
          >
            {pending ? gt("Starting session…") : gt("Start orchestrator")}
          </Button>
        </form>
      )}
    </>
  );
}
