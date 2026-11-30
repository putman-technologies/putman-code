import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useParams } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AgentOrchestratorAction, AgentOrchestratorChoice } from "@t3tools/contracts";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/markdownPipeline";
import { useGT } from "gt-react";
import { ArrowUpIcon, MessageSquareIcon, RefreshCwIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { isElectron } from "../../env";
import { ao } from "../../state/agentOrchestrator";
import { useProjects } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";
import { Button } from "../ui/button";
import ChatMarkdown from "../ChatMarkdown";
import { ComposerSurface } from "../chat/ComposerSurface";
import { MessageAuthorHeading, MESSAGE_HEADING_LEVEL } from "../chat/TimelineRowParts";
import { OrchestratorModelPicker } from "./OrchestratorModelPicker";

export function OrchestratorChatPage() {
  const gt = useGT();
  const target = useParams({
    from: "/_chat/orchestrator-chat/$environmentId/$projectId/$sessionId",
  });
  const project = useProjects().find(
    (p) => p.id === target.projectId && p.environmentId === target.environmentId,
  );
  const env = useEnvironment(project?.environmentId ?? null);
  return (
    <SidebarInset className="h-dvh min-w-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <MessageSquareIcon className="size-4" />
        <span className="text-sm font-medium">
          {[project?.title, env?.label].filter(Boolean).join(" · ") || gt("Session chat")}
        </span>
      </WorkspacePageHeader>
      {project &&
      target.sessionId &&
      env?.serverConfig?.environment.capabilities.agentOrchestratorChat ? (
        <Chat
          key={JSON.stringify(target)}
          project={project}
          sessionId={target.sessionId}
          controls={Boolean(env.serverConfig.environment.capabilities.agentOrchestratorControls)}
        />
      ) : (
        <p className="p-5">{gt("Connect to the project’s server to open this conversation.")}</p>
      )}
    </SidebarInset>
  );
}
function Chat({
  project,
  sessionId,
  controls,
}: {
  project: EnvironmentProject;
  sessionId: string;
  controls: boolean;
}) {
  const gt = useGT(),
    registry = useContext(RegistryContext);
  const [before, setBefore] = useState<number>(),
    [draft, setDraft] = useState(""),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const [choice, setChoice] = useState<AgentOrchestratorChoice>();
  const composer = useRef<HTMLTextAreaElement>(null);
  const locked = useRef(false),
    bottom = useRef<HTMLDivElement>(null),
    pinned = useRef(true);
  const { environmentId, id: projectId } = project;
  const target = { environmentId, input: { projectId, sessionId, ...(before ? { before } : {}) } };
  const atom = (before ? ao.history : ao.latest)(target),
    result = useAtomValue(atom);
  const execute = useAtomCommand(ao.act, { reportFailure: false });
  const data = result._tag === "Success" ? result.value : null;
  const last = data?.messages.at(-1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the last rendered message in the DOM while the reader stays at the bottom.
  useEffect(() => {
    if (!before && last && pinned.current) bottom.current?.scrollIntoView({ block: "nearest" });
  }, [before, last]);
  async function submit(action: Exclude<AgentOrchestratorAction, { kind: "register" | "start" }>) {
    if (locked.current || !data) return;
    locked.current = true;
    setPending(true);
    setError("");
    try {
      const reply = await execute({
        environmentId,
        input: { projectId, action },
      });
      if (reply._tag === "Failure") throw squashAtomCommandFailure(reply);
      if (action.kind === "message") setDraft("");
      if (action.kind === "switchModel") {
        setChoice(action.choice);
        registry.refresh(ao.directory({ environmentId, input: {} }));
      }
      pinned.current = true;
      setBefore(undefined);
      registry.refresh(ao.latest({ environmentId, input: { projectId, sessionId } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Check the conversation before sending again."));
    } finally {
      locked.current = false;
      setPending(false);
      composer.current?.focus();
    }
  }
  const send = () => {
    if (draft.trim()) void submit({ kind: "message", sessionId, text: draft.trim() });
  };
  const requests = before ? [] : (data?.requests ?? []);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2 sm:px-6">
        <div>
          <h1 className="text-sm font-semibold">{data?.name || gt("Session chat")}</h1>
          {data && (
            <span className="text-xs text-muted-foreground">
              {data.status === "needs_input" ? gt("Waiting for input") : data.status}
            </span>
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={() => registry.refresh(atom)}>
          <RefreshCwIcon className="size-4" />
          {gt("Refresh")}
        </Button>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className="mx-auto w-full max-w-(--chat-content-max-width)">
          {result._tag === "Initial" && <p role="status">{gt("Loading conversation…")}</p>}
          {result._tag === "Failure" && (
            <p role="alert">{String(squashAtomCommandFailure(result))}</p>
          )}
          {data?.before && (
            <Button size="sm" variant="outline" onClick={() => setBefore(data.before ?? undefined)}>
              {gt("Earlier messages")}
            </Button>
          )}
          {before && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                pinned.current = true;
                setBefore(undefined);
              }}
            >
              {gt("Latest messages")}
            </Button>
          )}
          {data && !data.messages.length && (
            <p className="py-4 text-sm text-muted-foreground">
              {gt("No messages in this part of the conversation.")}
            </p>
          )}
          <ol className="space-y-5">
            {data?.messages.map((m) => (
              <li
                key={m.sequence}
                className={
                  m.role === "user"
                    ? "ml-auto w-fit max-w-[80%] rounded-2xl bg-message p-3 text-message-foreground"
                    : "py-2"
                }
              >
                <MessageAuthorHeading>
                  {m.role === "user" ? gt("You") : m.role === "assistant" ? data.name : m.role}
                </MessageAuthorHeading>
                <ChatMarkdown
                  text={m.text}
                  cwd={project.workspaceRoot}
                  environmentId={environmentId}
                  lineBreaks={m.role === "user" || shouldPreserveAssistantLineBreaks(m.text)}
                  headingLevelOffset={MESSAGE_HEADING_LEVEL}
                />
              </li>
            ))}
          </ol>
          <div ref={bottom} />
        </div>
      </div>
      <div className="shrink-0 px-4 pb-3 sm:px-6">
        <div className="mx-auto max-w-(--chat-content-max-width)">
          {data?.status === "needs_input" && !requests.length && !before && (
            <p role="status" className="mb-2 rounded-lg border px-3 py-2 text-sm">
              {controls
                ? gt(
                    "This session is waiting for input. Open it in Agent Orchestrator if the request is missing here.",
                  )
                : gt(
                    "This session is waiting for input. Open it in Agent Orchestrator to review the request, or update the project server.",
                  )}
            </p>
          )}
          <div className="max-h-[35dvh] overflow-y-auto">
            {requests.map((r) => (
              <section
                aria-label={gt("Pending request")}
                key={r.requestId}
                className="mb-2 space-y-2 rounded-xl border bg-card p-3 text-sm"
              >
                <p className="font-semibold">
                  {r.kind === "approval" ? gt("Approval requested") : gt("Input requested")}
                </p>
                <p className="whitespace-pre-wrap break-words">{r.summary}</p>
                {r.command && (
                  <pre className="max-h-32 overflow-auto rounded bg-muted p-2 text-xs">
                    {r.command}
                  </pre>
                )}
                {controls && r.kind === "approval" && r.decisions.length ? (
                  <div className="flex flex-wrap gap-2">
                    {r.decisions.map((d) => (
                      <Button
                        key={d.id}
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() =>
                          void submit({
                            kind: "resolveApproval",
                            sessionId,
                            requestId: r.requestId,
                            decisionId: d.id,
                          })
                        }
                      >
                        {d.label}
                      </Button>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    {gt("Open this session in Agent Orchestrator to answer this request.")}
                  </p>
                )}
              </section>
            ))}
          </div>
          {error && (
            <p role="alert" className="mb-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <ComposerSurface.Shell>
              <ComposerSurface.Host>
                <ComposerSurface.Main>
                  <textarea
                    ref={composer}
                    aria-label={gt("Message")}
                    placeholder={gt("Message this session…")}
                    rows={2}
                    maxLength={8000}
                    value={draft}
                    readOnly={pending}
                    onChange={(e) => setDraft(e.target.value)}
                    className="block field-sizing-content max-h-48 min-h-12 w-full resize-none bg-transparent px-4 pt-3 text-sm outline-none placeholder:text-muted-foreground"
                    onKeyDown={(e) => {
                      if (
                        e.key !== "Enter" ||
                        e.shiftKey ||
                        e.altKey ||
                        e.ctrlKey ||
                        e.metaKey ||
                        e.nativeEvent.isComposing ||
                        e.keyCode === 229
                      )
                        return;
                      e.preventDefault();
                      if (!e.repeat && !pending && data) e.currentTarget.form?.requestSubmit();
                    }}
                  />
                  <div className="flex items-center justify-end gap-2 p-2">
                    {controls && (
                      <OrchestratorModelPicker
                        project={project}
                        sessionId={sessionId}
                        {...(data?.agent ? { currentAgent: data.agent } : {})}
                        {...(choice && choice.agent === data?.agent ? { choice } : {})}
                        disabled={pending || !data}
                        onChoose={(next) => {
                          if (next) void submit({ kind: "switchModel", sessionId, choice: next });
                        }}
                      />
                    )}
                    <Button
                      type="submit"
                      size="icon-sm"
                      className="rounded-full"
                      aria-label={gt("Send")}
                      title={gt("Send")}
                      disabled={pending || !draft.trim() || !data}
                    >
                      <ArrowUpIcon className="size-4" />
                    </Button>
                  </div>
                </ComposerSurface.Main>
              </ComposerSurface.Host>
            </ComposerSurface.Shell>
          </form>
        </div>
      </div>
    </div>
  );
}
