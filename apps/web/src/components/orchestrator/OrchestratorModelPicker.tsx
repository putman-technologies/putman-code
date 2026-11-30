import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AgentOrchestratorChoice } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { ao } from "../../state/agentOrchestrator";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

interface Props {
  project: EnvironmentProject;
  sessionId?: string;
  currentAgent?: string;
  choice?: AgentOrchestratorChoice;
  disabled: boolean;
  onChoose: (choice: AgentOrchestratorChoice | undefined) => void;
}
export function OrchestratorModelPicker(props: Props) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const agent = props.choice?.agent || props.currentAgent;
  const label =
    props.choice?.model ||
    (agent === "codex" ? "Codex" : agent === "claude-code" ? "Claude Code" : agent);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.disabled}
            aria-label={gt("Change model")}
          />
        }
      >
        {gt("Model")}
        {label && <span className="max-w-48 truncate text-muted-foreground">{label}</span>}
        <ChevronDownIcon className="size-3" />
      </PopoverTrigger>
      <PopoverPopup align="end" className="max-h-80 w-72 overflow-y-auto">
        {open && (
          <Options
            {...props}
            onChoose={(next) => {
              setOpen(false);
              props.onChoose(next);
            }}
          />
        )}
      </PopoverPopup>
    </Popover>
  );
}
function Options({ project, sessionId, choice, onChoose }: Props) {
  const gt = useGT();
  const result = useAtomValue(
    ao.models({
      environmentId: project.environmentId,
      input: { projectId: project.id, ...(sessionId ? { sessionId } : {}) },
    }),
  );
  if (result._tag === "Initial")
    return (
      <p className="p-2 text-sm" role="status">
        {gt("Loading models…")}
      </p>
    );
  if (result._tag === "Failure")
    return (
      <p className="p-2 text-sm" role="alert">
        {String(squashAtomCommandFailure(result))}
      </p>
    );
  const current = sessionId ? result.value.selected : choice;
  return (
    <div className="grid gap-1">
      {!sessionId && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="justify-start"
          onClick={() => onChoose(undefined)}
        >
          {gt("Project default")}
        </Button>
      )}
      {result.value.agents.map((a) => (
        <div key={a.agent} role="group" aria-label={a.label}>
          <p className="px-2 pt-2 text-xs font-semibold text-muted-foreground">{a.label}</p>
          {[
            ...(!sessionId || current?.agent !== a.agent
              ? [{ id: "", label: gt("Agent default") }]
              : []),
            ...a.models,
          ].map((m) => (
            <Button
              key={m.id}
              type="button"
              variant="ghost"
              size="sm"
              className="flex w-full justify-between"
              onClick={() => onChoose({ agent: a.agent, ...(m.id ? { model: m.id } : {}) })}
            >
              {m.label}
              {current?.agent === a.agent && (current.model ?? "") === m.id && (
                <CheckIcon className="size-3" />
              )}
            </Button>
          ))}
        </div>
      ))}
      {!result.value.agents.length && (
        <p className="p-2 text-sm">
          {gt("Install Codex or Claude Code on this server to choose a model.")}
        </p>
      )}
    </div>
  );
}
