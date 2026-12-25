import { playbookErrorMessage } from "@t3tools/client-runtime/state/playbook";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  PLAYBOOK_LIMITS,
  type PlaybookCategory,
  type PlaybookProposalResult,
  type PlaybookProposeChangeInput,
  type PlaybookVersionBump,
  type PlaybookWorkflow,
  type PlaybookWorkflowMode,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { playbook } from "~/state/playbook";
import { useAtomCommand } from "~/state/use-atom-command";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { openPlaybookLink } from "./openPlaybookLink";

export type PlaybookProposalAction =
  | "approve"
  | "reject"
  | "retire"
  | "bump"
  | "edit"
  | "create"
  | "category";

const WORKFLOW_ID = /^[A-Z0-9](?:[A-Z0-9-]{0,62}[A-Z0-9])?$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const BUMPS: ReadonlyArray<PlaybookVersionBump> = ["none", "patch", "minor", "major"];

/** The administrator's menu of changes to propose for one workflow, or for the library. */
export function PlaybookProposeMenu({
  workflow,
  onChoose,
}: {
  readonly workflow: PlaybookWorkflow | null;
  readonly onChoose: (action: PlaybookProposalAction) => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="outline" />}>
        <PullRequestGlyph.pullRequest aria-hidden />
        {gt`Propose change`}
        <ChevronDownIcon aria-hidden className="size-3" />
      </MenuTrigger>
      <MenuPopup align="end">
        {workflow !== null ? (
          <>
            <MenuItem disabled={workflow.status === "approved"} onClick={() => onChoose("approve")}>
              {gt`Approve`}
            </MenuItem>
            <MenuItem disabled={workflow.status === "rejected"} onClick={() => onChoose("reject")}>
              {gt`Reject`}
            </MenuItem>
            <MenuItem
              disabled={workflow.status === "deprecated"}
              onClick={() => onChoose("retire")}
            >
              {gt`Retire`}
            </MenuItem>
            <MenuItem onClick={() => onChoose("bump")}>{gt`Bump version`}</MenuItem>
            <MenuItem onClick={() => onChoose("edit")}>{gt`Edit`}</MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        <MenuItem onClick={() => onChoose("create")}>{gt`New workflow`}</MenuItem>
        <MenuItem onClick={() => onChoose("category")}>{gt`Edit category`}</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/**
 * Opens a pull request against the playbook repository with the change. Nothing in the library
 * changes until that pull request is reviewed, merged and synced.
 */
export function PlaybookProposeDialog({
  environmentId,
  action,
  workflow,
  markdown,
  categories,
  workflows,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly action: PlaybookProposalAction;
  readonly workflow: PlaybookWorkflow | null;
  /** The workflow file, to start an edit from. */
  readonly markdown: string | null;
  readonly categories: ReadonlyArray<PlaybookCategory>;
  readonly workflows: ReadonlyArray<PlaybookWorkflow>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const proposeChange = useAtomCommand(playbook.proposeChange, { reportFailure: false });
  const [note, setNote] = useState("");
  const [bump, setBump] = useState<PlaybookVersionBump>(
    action === "bump" || action === "edit" ? "patch" : "none",
  );
  const [replacedBy, setReplacedBy] = useState<string | null>(null);
  const [workflowId, setWorkflowId] = useState("");
  const [title, setTitle] = useState(action === "edit" ? (workflow?.title ?? "") : "");
  const [description, setDescription] = useState(
    action === "edit" ? (workflow?.description ?? "") : "",
  );
  const [category, setCategory] = useState<string | null>(
    action === "edit" ? (workflow?.category ?? null) : (categories[0]?.id ?? null),
  );
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? "");
  const [mode, setMode] = useState<PlaybookWorkflowMode>("read-only");
  const [body, setBody] = useState(action === "edit" ? (markdown ?? "") : "");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<PlaybookProposalResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const trimmedNote = note.trim();
  const input = ((): PlaybookProposeChangeInput | null => {
    if (trimmedNote.length === 0) return null;
    if (action === "create") {
      if (!WORKFLOW_ID.test(workflowId) || category === null) return null;
      if (!title.trim() || !description.trim() || !body.trim()) return null;
      return {
        kind: "create",
        workflowId,
        title: title.trim(),
        description: description.trim(),
        category,
        mode,
        body,
        note: trimmedNote,
      };
    }
    if (action === "category") {
      if (!SLUG.test(categoryId) || !title.trim()) return null;
      return {
        kind: "category",
        categoryId,
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        note: trimmedNote,
      };
    }
    if (workflow === null) return null;
    const base = { kind: "update" as const, workflowId: workflow.id, note: trimmedNote };
    switch (action) {
      case "approve":
        return { ...base, status: "approved", bump };
      case "reject":
        return { ...base, status: "rejected", bump: "none" };
      case "retire":
        return {
          ...base,
          status: "deprecated",
          bump: "none",
          ...(replacedBy === null ? {} : { replacedBy }),
        };
      case "bump":
        return bump === "none" ? null : { ...base, bump };
      case "edit": {
        const changed = {
          ...(title.trim() && title.trim() !== workflow.title ? { title: title.trim() } : {}),
          ...(description.trim() && description.trim() !== workflow.description
            ? { description: description.trim() }
            : {}),
          ...(category !== null && category !== workflow.category ? { category } : {}),
          ...(body.trim() && body !== markdown ? { body } : {}),
        };
        return Object.keys(changed).length === 0 ? null : { ...base, ...changed, bump };
      }
    }
  })();

  const submit = async () => {
    if (input === null || submitting) return;
    setSubmitting(true);
    setError(null);
    const outcome = await proposeChange({ environmentId, input });
    setSubmitting(false);
    if (outcome._tag === "Failure") {
      if (!isAtomCommandInterrupted(outcome))
        setError(playbookErrorMessage(squashAtomCommandFailure(outcome), m));
      return;
    }
    setResult(outcome.value);
  };

  const heading =
    action === "approve"
      ? gt`Propose approving this workflow`
      : action === "reject"
        ? gt`Propose rejecting this workflow`
        : action === "retire"
          ? gt`Propose retiring this workflow`
          : action === "bump"
            ? gt`Propose a new version`
            : action === "edit"
              ? gt`Propose an edit`
              : action === "create"
                ? gt`Propose a new workflow`
                : gt`Propose a category change`;
  const categoryTitles = new Map(categories.map((entry) => [entry.id, entry.title]));
  const bumpLabel = (value: PlaybookVersionBump) =>
    value === "none"
      ? gt`Keep the version`
      : value === "patch"
        ? gt`Patch (x.y.Z)`
        : value === "minor"
          ? gt`Minor (x.Y.0)`
          : gt`Major (X.0.0)`;
  const showBump = action === "approve" || action === "bump" || action === "edit";

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          <DialogDescription>
            {workflow !== null && action !== "create" && action !== "category" ? (
              <T>
                <Var>{workflow.id}</Var> v<Var>{workflow.version}</Var>. The server opens a pull
                request in the playbook repository with its GitHub credential. Nothing changes until
                the pull request is reviewed and merged, then synced.
              </T>
            ) : (
              <T>
                The server opens a pull request in the playbook repository with its GitHub
                credential. Nothing changes until the pull request is reviewed and merged, then
                synced.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {result !== null ? (
            <div role="status" className="grid gap-3 text-sm">
              <p>
                <T>
                  Pull request #<Var>{result.number}</Var> is open on branch{" "}
                  <Var>{result.branch}</Var>. Nothing changes until the pull request is reviewed and
                  merged, then synced.
                </T>
              </p>
              {result.url.startsWith("https://") ? (
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void openPlaybookLink(result.url)}
                  >
                    <PullRequestGlyph.pullRequest aria-hidden />
                    {gt`Open pull request`}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-4">
              {action === "create" ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="playbook-propose-id">{gt`Workflow id`}</Label>
                  <Input
                    id="playbook-propose-id"
                    value={workflowId}
                    maxLength={64}
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- an example workflow id, not copy
                    placeholder="SEC-API-001"
                    onChange={(event) => setWorkflowId(event.target.value.toUpperCase())}
                  />
                  <p className="text-xs text-muted-foreground">
                    {gt`Capital letters, digits and hyphens.`}
                  </p>
                </div>
              ) : null}
              {action === "category" ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="playbook-propose-category-id">{gt`Category id`}</Label>
                  <Input
                    id="playbook-propose-category-id"
                    value={categoryId}
                    maxLength={64}
                    list="playbook-propose-categories"
                    onChange={(event) => setCategoryId(event.target.value.toLowerCase())}
                  />
                  <datalist id="playbook-propose-categories">
                    {categories.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.title}
                      </option>
                    ))}
                  </datalist>
                  <p className="text-xs text-muted-foreground">
                    {gt`An existing id renames that category; a new one adds it. Lowercase letters, digits and hyphens.`}
                  </p>
                </div>
              ) : null}
              {action === "edit" || action === "create" || action === "category" ? (
                <>
                  <div className="grid gap-1.5">
                    <Label htmlFor="playbook-propose-title">{gt`Title`}</Label>
                    <Input
                      id="playbook-propose-title"
                      dir="auto"
                      maxLength={200}
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="playbook-propose-description">{gt`Description`}</Label>
                    <Textarea
                      id="playbook-propose-description"
                      dir="auto"
                      rows={3}
                      maxLength={2_000}
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                    />
                  </div>
                </>
              ) : null}
              {action === "edit" || action === "create" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label>{gt`Category`}</Label>
                    <Select
                      value={category}
                      onValueChange={(next) => {
                        if (next !== null) setCategory(next);
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`Category`}>
                        <SelectValue>
                          {(value: string | null) =>
                            value === null
                              ? gt`Choose a category`
                              : (categoryTitles.get(value) ?? value)
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup alignItemWithTrigger={false}>
                        {categories.map((entry) => (
                          <SelectItem key={entry.id} hideIndicator value={entry.id}>
                            {entry.title}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                  {action === "create" ? (
                    <div className="grid gap-1.5">
                      <Label>{gt`Mode`}</Label>
                      <Select
                        value={mode}
                        onValueChange={(next) => {
                          if (next !== null) setMode(next);
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={gt`Mode`}>
                          <SelectValue>
                            {(value: PlaybookWorkflowMode) =>
                              value === "read-only" ? gt`Read-only` : gt`Read-write`
                            }
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup alignItemWithTrigger={false}>
                          <SelectItem hideIndicator value="read-only">
                            {gt`Read-only`}
                          </SelectItem>
                          <SelectItem hideIndicator value="read-write">
                            {gt`Read-write`}
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {action === "edit" || action === "create" ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="playbook-propose-body">{gt`Workflow file (Markdown)`}</Label>
                  <Textarea
                    id="playbook-propose-body"
                    rows={12}
                    maxLength={PLAYBOOK_LIMITS.promptBytes}
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                  />
                </div>
              ) : null}
              {action === "retire" ? (
                <div className="grid gap-1.5">
                  <Label>{gt`Replaced by (optional)`}</Label>
                  <Select value={replacedBy} onValueChange={(next) => setReplacedBy(next)}>
                    <SelectTrigger size="sm" aria-label={gt`Replaced by (optional)`}>
                      <SelectValue>
                        {(value: string | null) =>
                          value === null ? gt`Nothing replaces it` : value
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup alignItemWithTrigger={false}>
                      <SelectItem hideIndicator value={null}>
                        {gt`Nothing replaces it`}
                      </SelectItem>
                      {workflows
                        .filter(
                          (entry) => entry.id !== workflow?.id && entry.status !== "deprecated",
                        )
                        .map((entry) => (
                          <SelectItem key={entry.id} hideIndicator value={entry.id}>
                            {entry.id} · {entry.title}
                          </SelectItem>
                        ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              {showBump ? (
                <div className="grid gap-1.5">
                  <Label>{gt`Version`}</Label>
                  <Select
                    value={bump}
                    onValueChange={(next) => {
                      if (next !== null) setBump(next);
                    }}
                  >
                    <SelectTrigger size="sm" className="sm:w-56" aria-label={gt`Version`}>
                      <SelectValue>{(value: PlaybookVersionBump) => bumpLabel(value)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup alignItemWithTrigger={false}>
                      {BUMPS.filter((value) => action !== "bump" || value !== "none").map(
                        (value) => (
                          <SelectItem key={value} hideIndicator value={value}>
                            {bumpLabel(value)}
                          </SelectItem>
                        ),
                      )}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              <div className="grid gap-1.5">
                <Label htmlFor="playbook-propose-note">{gt`Note for reviewers (required)`}</Label>
                <Textarea
                  id="playbook-propose-note"
                  dir="auto"
                  rows={3}
                  maxLength={PLAYBOOK_LIMITS.noteChars}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
              {error !== null ? (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {error}
                </p>
              ) : null}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          {result !== null ? (
            <Button onClick={onClose}>{gt`Done`}</Button>
          ) : (
            <>
              <Button variant="outline" disabled={submitting} onClick={onClose}>
                {gt`Cancel`}
              </Button>
              <Button disabled={input === null || submitting} onClick={() => void submit()}>
                {gt`Open pull request`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
