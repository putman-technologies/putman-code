import type { RepoWorkflow } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { Input } from "../ui/input";
import { Select, SelectTrigger, SelectPopup, SelectItem } from "../ui/select";

/** A workflow's manual-run inputs, as a form. */
export function RepoWorkflowFields({
  workflow,
  values,
  onChange,
}: {
  workflow: RepoWorkflow;
  values: Readonly<Record<string, string>>;
  onChange: (name: string, value: string) => void;
}) {
  const gt = useGT();
  return workflow.fields.map((f) => (
    <div key={f.name} className="grid gap-1 text-sm">
      <span>
        {f.name}
        {f.required ? " *" : ""}
      </span>
      {f.description && <span className="text-xs text-muted-foreground">{f.description}</span>}
      {f.type === "choice" || f.type === "boolean" ? (
        <Select
          modal={false}
          value={values[f.name] ?? ""}
          onValueChange={(v) => onChange(f.name, String(v ?? ""))}
        >
          <SelectTrigger aria-label={f.name}>
            {values[f.name] || gt`Choose an option`}
          </SelectTrigger>
          <SelectPopup>
            {(f.type === "boolean" ? ["true", "false"] : f.options).map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : (
        <Input
          aria-label={f.name}
          type={f.type === "number" ? "number" : "text"}
          value={values[f.name] ?? ""}
          onChange={(e) => onChange(f.name, e.target.value)}
        />
      )}
    </div>
  ));
}

/** Starting values: each input's default, else the first choice, false, or empty. */
export function initialWorkflowInputs(
  workflow: RepoWorkflow,
  mergeSha: string | null,
  remembered: Readonly<Record<string, string>> = {},
) {
  return Object.fromEntries(
    workflow.fields.map((f) => [
      f.name,
      remembered[f.name] ??
        f.defaultValue ??
        (f.name === "source_sha" && mergeSha
          ? mergeSha
          : f.type === "boolean"
            ? "false"
            : f.type === "choice"
              ? (f.options[0] ?? "")
              : ""),
    ]),
  );
}

/** Whether every required input has a value. */
export const workflowInputsComplete = (
  workflow: RepoWorkflow,
  values: Readonly<Record<string, string>>,
) => !workflow.fields.some((f) => f.required && !values[f.name]?.trim());

/** The inputs to send: empty ones left out, so the workflow's defaults apply. */
export const workflowInputsToSend = (values: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ""));
