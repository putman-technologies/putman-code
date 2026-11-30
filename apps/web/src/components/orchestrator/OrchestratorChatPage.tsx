import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useParams } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { MessageSquareIcon, RefreshCwIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { isElectron } from "../../env";
import { ao } from "../../state/agentOrchestrator";
import { useProjects } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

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
        <Chat key={JSON.stringify(target)} project={project} sessionId={target.sessionId} />
      ) : (
        <p className="p-5">{gt("Connect to the project’s server to open this conversation.")}</p>
      )}
    </SidebarInset>
  );
}
function Chat({ project, sessionId }: { project: EnvironmentProject; sessionId: string }) {
  const gt = useGT(),
    registry = useContext(RegistryContext);
  const [before, setBefore] = useState<number>(),
    [draft, setDraft] = useState(""),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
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
  async function send() {
    if (locked.current || !draft.trim()) return;
    locked.current = true;
    setPending(true);
    setError("");
    try {
      const reply = await execute({
        environmentId,
        input: { projectId, action: { kind: "message", sessionId, text: draft.trim() } },
      });
      if (reply._tag === "Failure") throw squashAtomCommandFailure(reply);
      setDraft("");
      pinned.current = true;
      setBefore(undefined);
      registry.refresh(ao.latest({ environmentId, input: { projectId, sessionId } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Check the conversation before sending again."));
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-4 sm:px-7">
      <div className="flex items-center justify-between gap-3 border-b py-4">
        <div>
          <h1 className="text-xl font-semibold">{data?.name || gt("Session chat")}</h1>
          {data && <span className="text-xs text-muted-foreground">{data.status}</span>}
        </div>
        <Button variant="ghost" size="sm" onClick={() => registry.refresh(atom)}>
          <RefreshCwIcon className="size-4" />
          {gt("Refresh")}
        </Button>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto py-4"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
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
        <ol className="space-y-4">
          {data?.messages.map((m) => (
            <li
              key={m.sequence}
              className={
                m.role === "user"
                  ? "ml-auto w-fit max-w-[90%] rounded-2xl bg-muted px-4 py-3"
                  : "py-2"
              }
            >
              <span className="text-xs font-medium text-muted-foreground">
                {m.role === "user" ? gt("You") : m.role === "assistant" ? data.name : m.role}
              </span>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm">{m.text}</p>
            </li>
          ))}
        </ol>
        <div ref={bottom} />
      </div>
      <form
        className="grid shrink-0 gap-2 border-t py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {error && <span role="alert">{error}</span>}
        <Textarea
          aria-label={gt("Message")}
          placeholder={gt("Message this session…")}
          rows={2}
          maxLength={8000}
          value={draft}
          disabled={pending}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button
          type="submit"
          className="justify-self-end"
          disabled={pending || !draft.trim() || !data}
        >
          {pending ? gt("Sending…") : gt("Send")}
        </Button>
      </form>
    </div>
  );
}
