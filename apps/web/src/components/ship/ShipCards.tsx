import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { canActInThread } from "@t3tools/client-runtime/state/people";
import type { EnvironmentId, ShipDeploy, ShipEvent } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CircleCheckIcon, CircleHelpIcon, CircleXIcon, ExternalLinkIcon } from "lucide-react";

import { readLocalApi } from "~/localApi";
import { useQuietThreadShell } from "~/state/entities";
import { useOwnerName } from "~/state/help";
import { useEnvironmentPeople } from "~/state/people";
import { cn } from "~/lib/utils";
import { type HelpAuthor, helpAuthor } from "@t3tools/client-runtime/state/help";
import { writeHandoffToComposer } from "../pullRequest/usePullRequestActions";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  buildFixDeployPrompt,
  recentShipEvents,
  shipDeployTarget,
  shipDeployTone,
  type ShipDeployTone,
} from "./ship.logic";

/** How many merges and deploys the chat shows, newest first. */
const SHOWN_EVENTS = 3;

function openExternal(url: string) {
  void readLocalApi()?.shell.openExternal(url);
}

function DeployToneIcon({ tone }: { tone: ShipDeployTone }) {
  switch (tone) {
    case "running":
      return <Spinner aria-hidden className="size-4 shrink-0" />;
    case "success":
      return <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />;
    case "failure":
      return <CircleXIcon aria-hidden className="size-4 shrink-0 text-destructive" />;
    case "unknown":
      return <CircleHelpIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />;
  }
}

/**
 * The chat's newest merges and deploys at the end of the timeline. A failed deploy offers to
 * hand its logs to the agent.
 */
export function ThreadShipCards(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly events: ReadonlyArray<ShipEvent>;
}) {
  const gt = useGT();
  const people = useEnvironmentPeople(props.environmentId);
  const ownerName = useOwnerName(props.environmentId);
  const threadRef = scopeThreadRef(props.environmentId, props.threadId as never);
  const thread = useQuietThreadShell(threadRef);
  const canAct = thread !== null && canActInThread(thread, people);
  const shown = recentShipEvents(props.events, SHOWN_EVENTS);
  if (shown.length === 0) return null;

  const actorName = (event: ShipEvent): string => {
    const author: HelpAuthor = helpAuthor(
      {
        ...(event.actorPersonId === undefined ? {} : { authorPersonId: event.actorPersonId }),
        via: "person",
      },
      people,
      ownerName,
    );
    switch (author.kind) {
      case "you":
        return gt`You`;
      case "owner":
        return author.name === "" ? gt`The owner` : author.name;
      case "person":
        return author.name === "" ? gt`A teammate` : author.name;
    }
  };

  const deployTitle = (deploy: ShipDeploy, name: string): string => {
    const target = shipDeployTarget(deploy);
    switch (shipDeployTone(deploy)) {
      case "running":
        return target === null
          ? gt`${{ name }} started a deploy of ${{ branch: deploy.ref }}`
          : gt`${{ name }} is deploying ${{ branch: deploy.ref }} to ${{ target }}`;
      case "success":
        return target === null
          ? gt`${{ name }} deployed ${{ branch: deploy.ref }}`
          : gt`${{ name }} deployed ${{ branch: deploy.ref }} to ${{ target }}`;
      case "failure":
        return gt`${{ name }}'s deploy of ${{ branch: deploy.ref }} failed`;
      case "unknown":
        return gt`${{ name }} started ${{ workflow: deploy.workflowFile }}`;
    }
  };

  const askToFix = (deploy: ShipDeploy) => {
    writeHandoffToComposer(threadRef, { prompt: buildFixDeployPrompt(deploy) });
    toastManager.add({
      type: "success",
      title: gt`Added to the composer`,
      description: gt`Review the message, then send it to the agent.`,
    });
  };

  return (
    <section
      data-testid="thread-ship-cards"
      aria-label={gt`Merges and deploys`}
      className="flex min-w-0 flex-col gap-1 rounded-xl border border-border/60 bg-card p-1"
    >
      {shown.map((event) => {
        const name = actorName(event);
        if (event.kind === "merged") {
          const { merge } = event;
          return (
            <div key={event.eventId} className="flex min-h-9 min-w-0 items-center gap-2 px-2.5">
              <PullRequestGlyph.merged aria-hidden className="size-4 shrink-0 text-icon-muted" />
              <p className="min-w-0 flex-1 truncate text-sm text-foreground">
                {gt`${{ name }} merged #${{ number: merge.number }} into ${{ branch: merge.baseBranch }}`}
              </p>
              <span className="shrink-0 text-xs text-muted-foreground">
                <RelativeTime timestamp={event.createdAt} />
              </span>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Open the pull request`}
                onClick={() => openExternal(merge.url)}
              >
                <ExternalLinkIcon aria-hidden className="size-3.5" />
              </Button>
            </div>
          );
        }
        const { deploy } = event;
        const tone = shipDeployTone(deploy);
        return (
          <div
            key={event.eventId}
            className={cn(
              "flex min-w-0 flex-col gap-1 rounded-lg px-2.5 py-1.5",
              tone === "failure" && "border border-destructive/30 bg-background",
            )}
            data-testid="ship-deploy-card"
            data-tone={tone}
          >
            <div className="flex min-h-6 min-w-0 items-center gap-2">
              <DeployToneIcon tone={tone} />
              <p className="min-w-0 flex-1 truncate text-sm text-foreground">
                {deployTitle(deploy, name)}
              </p>
              <span className="shrink-0 text-xs text-muted-foreground">
                <RelativeTime timestamp={deploy.completedAt ?? event.updatedAt} />
              </span>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Open the run on GitHub`}
                onClick={() => openExternal(deploy.url)}
              >
                <ExternalLinkIcon aria-hidden className="size-3.5" />
              </Button>
            </div>
            {tone === "failure" && canAct ? (
              <div className="flex justify-end">
                <Button size="xs" variant="outline" onClick={() => askToFix(deploy)}>
                  {gt`Ask the agent to fix it`}
                </Button>
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
