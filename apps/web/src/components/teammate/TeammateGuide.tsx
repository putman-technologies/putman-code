import { useAtomValue } from "@effect/atom-react";
import { environmentPresentationLabel } from "@t3tools/client-runtime/connection";
import type { EnvironmentId, PersonId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import {
  EyeIcon,
  LockKeyholeIcon,
  type LucideIcon,
  Share2Icon,
  UserRoundIcon,
  UsersIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { peopleByEnvironmentAtom } from "../../state/people";
import { useEnvironmentPresentation } from "../../state/presentation";
import { DialogWindow } from "../DialogWindow";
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
import {
  type TeammateEnvironment,
  teammateGuideKey,
  unseenTeammateGuide,
} from "./teammateGuide.logic";

const SEEN_KEY = "stoke:teammate-guide:seen";
const Seen = Schema.Array(Schema.String);
const NOTHING_SEEN: ReadonlyArray<string> = [];

type Request = TeammateEnvironment & { readonly id: number };
const requestAtom = Atom.make<Request | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("teammate-guide:request"),
);
let nextRequestId = 0;

/** Opens the guide again for a server where this app is a teammate. */
export function openTeammateGuide(environmentId: EnvironmentId, personId: PersonId) {
  appAtomRegistry.set(requestAtom, { id: ++nextRequestId, environmentId, personId });
}

/**
 * Walks a teammate through working on the owner's server: the first time this app signs in to a
 * server as one, and whenever they open it again from the command palette.
 */
export function TeammateGuideHost() {
  const people = useAtomValue(peopleByEnvironmentAtom);
  const request = useAtomValue(requestAtom);
  const [seen, setSeen] = useLocalStorage(SEEN_KEY, NOTHING_SEEN, Seen);
  const unseen = unseenTeammateGuide(people, seen);
  const shown = request ?? (unseen === undefined ? null : { ...unseen, id: 0 });
  if (shown === null) return null;
  const close = () => {
    const key = teammateGuideKey(shown);
    setSeen((current) => (current.includes(key) ? current : [...current, key]));
    if (appAtomRegistry.get(requestAtom) === request) appAtomRegistry.set(requestAtom, null);
  };
  return (
    <DialogWindow key={`${teammateGuideKey(shown)} ${shown.id}`} onWindowClosed={close}>
      <TeammateGuideDialog environmentId={shown.environmentId} onClose={close} />
    </DialogWindow>
  );
}

interface GuideStep {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: ReactNode;
  readonly points: ReadonlyArray<ReactNode>;
}

function TeammateGuideDialog({
  environmentId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { presentation } = useEnvironmentPresentation(environmentId);
  const serverName =
    presentation == null ? gt`this server` : environmentPresentationLabel(presentation);
  const [index, setIndex] = useState(0);
  const steps = teammateGuideSteps(gt, serverName);
  const step = steps[index] ?? steps[0]!;
  const last = index === steps.length - 1;
  const Icon = step.icon;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-lg" data-testid="teammate-guide">
        <DialogHeader>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Icon aria-hidden className="size-4" />
            <span>{gt`Step ${{ step: index + 1 }} of ${{ total: steps.length }}`}</span>
          </div>
          <DialogTitle>{step.title}</DialogTitle>
          <DialogDescription>{step.description}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="list-disc space-y-2 ps-5 text-sm">
            {step.points.map((point, position) => (
              // The steps are fixed, so a point's place is its identity.
              // oxlint-disable-next-line react/no-array-index-key -- fixed list, never reordered
              <li key={position}>{point}</li>
            ))}
          </ul>
          {last ? (
            <p className="mt-4 text-xs text-muted-foreground">
              <T>
                Open this guide again from the command palette: <strong>Teammate guide</strong>.
              </T>
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {index > 0 ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setIndex(index - 1)}>
              {gt`Back`}
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {gt`Skip`}
            </Button>
          )}
          <Button type="button" size="sm" onClick={() => (last ? onClose() : setIndex(index + 1))}>
            {last ? gt`Done` : gt`Next`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function teammateGuideSteps(gt: ReturnType<typeof useGT>, serverName: string): GuideStep[] {
  return [
    {
      icon: UsersIcon,
      title: gt`Welcome to ${{ server: serverName }}`,
      description: gt`You're a teammate here. The owner shares projects with you, and you see only those: no other projects, no settings, and nobody else's keys.`,
      points: [
        <T key="start">
          To start, press <strong>New chat</strong>, then click the project name above the message
          box and pick one of your projects.
        </T>,
        <T key="active">
          Your projects show as tiles at the top of the sidebar. Click one to see only its chats, or{" "}
          <strong>All</strong> to see every chat again.
        </T>,
      ],
    },
    {
      icon: UserRoundIcon,
      title: gt`Your agents, your accounts`,
      description: gt`Your agents work under your own Claude or ChatGPT account and your own keys, never the owner's.`,
      points: [
        gt`You signed in to Claude and ChatGPT during setup. If you skipped it, open a terminal in one of your threads and run claude, then /login. For ChatGPT, run codex login --device-auth.`,
        gt`If a new thread says no provider can run it, add your own Claude or ChatGPT in Settings → Providers, then sign in to it.`,
        gt`Your commits and pushes go out under your own name and GitHub account.`,
      ],
    },
    {
      icon: EyeIcon,
      title: gt`Who sees what`,
      description: gt`Your threads are private to you until you tag someone. The owner's are private to them.`,
      points: [
        <T key="tag">
          Type <strong>@</strong> and a name in a thread to tag someone. They get your message and
          can read that whole thread. Your agent doesn't get it.
        </T>,
        <T key="others">
          Threads someone tagged you in show their initials. You can read them and reply with notes,
          but only they can message that agent.
        </T>,
        <T key="stop">
          To make a thread private again, click <strong>Shared with</strong> at the top of it and
          remove the person.
        </T>,
        gt`The project's files are shared, so others see what your agents change there. The owner runs this server, so private means private in the app.`,
      ],
    },
    {
      icon: LockKeyholeIcon,
      title: gt`Keep secrets out of chats`,
      description: gt`You may tag someone in a thread later, and they can then read all of it.`,
      points: [
        gt`Never paste a password, API key or token into a message, and don't ask an agent to print one.`,
        gt`When an agent needs a secret, it opens a private card. What you type there goes to the tool and never appears in the thread.`,
        gt`Your keys live in a private settings file on this server. To add or change one, ask the owner.`,
        gt`Keep each project's code and data inside that project, out of other projects and personal accounts.`,
      ],
    },
    {
      icon: Share2Icon,
      title: gt`Share with the project`,
      description: gt`Your threads are private, but your code can be for everyone. To hand something over:`,
      points: [
        <T key="code">
          Code: use <strong>Commit & push</strong> at the top of the thread, then{" "}
          <strong>Create PR</strong> so it can be reviewed.
        </T>,
        <T key="thread">
          A thread: type <strong>@</strong> and the person's name in it. They get an alert and can
          open it.
        </T>,
        <T key="help">
          Stuck? Press the <strong>Ask for help</strong> button with the hand at the top of your
          thread. The owner gets an alert and answers with notes in the thread. Your agents can ask
          them too.
        </T>,
        <T key="ask">
          Need another project, a tool or a key? Ask the owner of <Var>{serverName}</Var>.
        </T>,
      ],
    },
  ];
}
