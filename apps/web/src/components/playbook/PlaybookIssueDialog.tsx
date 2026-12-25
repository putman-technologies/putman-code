import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  IssueTrackerKind,
  type PlaybookExecutionFindings,
  type PlaybookFinding,
} from "@t3tools/contracts";
import { playbookFindingIssue } from "@t3tools/shared/playbook";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { issueEnvironment } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";

import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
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
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { playbookIssueScope } from "./playbook.logic";
import { openPlaybookLink } from "./openPlaybookLink";

const GITHUB = IssueTrackerKind.make("github");

/**
 * Files one finding as an issue in the project's own GitHub repository, only after the person has
 * read and edited it. Findings can quote code, so the dialog asks them to remove anything secret.
 */
export function PlaybookIssueDialog({
  project,
  finding,
  report,
  onClose,
}: {
  readonly project: EnvironmentProject;
  readonly finding: PlaybookFinding;
  readonly report: Pick<PlaybookExecutionFindings, "workflowId" | "workflowTitle">;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const createIssue = useAtomCommand(issueEnvironment.create, { reportFailure: false });
  const scope = playbookIssueScope(project.repositoryIdentity);
  const [draft, setDraft] = useState(() => playbookFindingIssue(finding, report));
  const [creating, setCreating] = useState(false);
  const title = draft.title.trim();
  const canCreate = scope !== null && title.length > 0 && !creating;

  const create = async () => {
    if (!canCreate || scope === null) return;
    setCreating(true);
    const result = await createIssue({
      environmentId: project.environmentId,
      input: {
        projectId: project.id,
        tracker: GITHUB,
        ...(scope.host === undefined ? {} : { host: scope.host }),
        scope: scope.scope,
        title: title.slice(0, 1_024),
        body: draft.body.slice(0, 65_536),
        labels: [],
        assignees: [],
      },
    });
    setCreating(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`The issue wasn't created`,
        description: readableFailure(
          squashAtomCommandFailure(result),
          gt`GitHub refused it. Check Settings → Source control.`,
        ),
      });
      return;
    }
    const url = result.value.url;
    toastManager.add({
      type: "success",
      title: gt`Issue ${{ key: result.value.displayKey }} created`,
      ...(url.startsWith("https://")
        ? {
            actionProps: {
              children: gt({ context: "button, opens the new issue" })`Open`,
              onClick: () => void openPlaybookLink(url),
            },
          }
        : {}),
    });
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !creating) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{gt`Create a GitHub issue from this finding`}</DialogTitle>
          <DialogDescription>
            {scope === null ? (
              <T>This project has no GitHub repository, so there is nowhere to file the issue.</T>
            ) : (
              <T>
                The issue goes to <Var>{scope.scope}</Var>, this project's repository. Everyone who
                can see that repository can read it.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            <p role="note" className="rounded-md border border-warning/40 p-3 text-sm">
              <T>
                Remove secrets, credentials, tokens, patient data and other private details before
                you create the issue. Findings can quote code and configuration.
              </T>
            </p>
            <div className="grid gap-1.5">
              <Label htmlFor="playbook-issue-title">{gt`Title`}</Label>
              <Input
                id="playbook-issue-title"
                dir="auto"
                maxLength={1_024}
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="playbook-issue-body">{gt`Body`}</Label>
              <Textarea
                id="playbook-issue-body"
                dir="auto"
                rows={14}
                maxLength={65_536}
                value={draft.body}
                onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              />
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={creating} onClick={onClose}>
            {gt`Cancel`}
          </Button>
          <Button disabled={!canCreate} onClick={() => void create()}>
            {gt`Create issue`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
