import { initialsOf } from "@t3tools/client-runtime/account-initials";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { activePeople, environmentPeopleOf } from "@t3tools/client-runtime/state/people";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type AuthPairingCredentialResult,
  type EnvironmentId,
  type PeopleMutation,
  type PersonId,
  type PersonSummary,
  type ProjectId,
  OWNER_NAME_MAX_LENGTH,
} from "@t3tools/contracts";
import { msg, T, useGT, Var, plural, part } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  EllipsisIcon,
  FolderIcon,
  LinkIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  type ServerClientSessionRecord,
  type ServerPairingLinkRecord,
} from "~/environments/primary";
import { m as resolveMessage } from "~/i18n/messages";
import { requestConfirmDialog } from "~/confirmDialog";
import { authEnvironment } from "~/state/auth";
import { useProjects } from "~/state/entities";
import { peopleEnvironment } from "~/state/people";
import { useEnvironmentQuery } from "~/state/query";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useAtomCommand } from "~/state/use-atom-command";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useOwnerName } from "~/state/help";
import { putmanPlus } from "~/account/putmanPlus";
import { readPlan } from "~/account/stokePlus";
import { PersonInitials } from "../PersonInitials";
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
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { StokePlusDialog, type StokePlusNeed } from "./StokePlusDialog";

/** Toasts a failed people change; an interrupted one says nothing. */
export function reportPeopleFailure(result: AtomCommandResult<unknown, unknown>, title: string) {
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : resolveMessage(msg("The environment request failed.")),
    }),
  );
}

type PersonDialog =
  | { readonly kind: "add" }
  | { readonly kind: "rename"; readonly person: PersonSummary };

/**
 * The people the owner added to an environment: who they are, which projects they see, the
 * invites waiting for them and the devices they signed in on.
 */
export function PeopleSettings({
  environmentId,
  canWrite,
  pairingLinks,
  clientSessions,
  renderAccess,
  onInviteCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
  readonly pairingLinks: ReadonlyArray<ServerPairingLinkRecord>;
  readonly clientSessions: ReadonlyArray<ServerClientSessionRecord>;
  readonly renderAccess: (
    pairingLinks: ReadonlyArray<ServerPairingLinkRecord>,
    clientSessions: ReadonlyArray<ServerClientSessionRecord>,
  ) => ReactNode;
  readonly onInviteCreated: (result: AuthPairingCredentialResult) => void;
}) {
  const gt = useGT();
  const directory = useEnvironmentQuery(peopleEnvironment.directory({ environmentId, input: {} }));
  const people = activePeople(environmentPeopleOf(directory.data));
  const projects = useProjects()
    .filter((project) => project.environmentId === environmentId)
    .toSorted((a, b) => a.title.localeCompare(b.title));
  const mutate = useAtomCommand(peopleEnvironment.mutate, { reportFailure: false });
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const [dialog, setDialog] = useState<PersonDialog | null>(null);
  const [need, setNeed] = useState<StokePlusNeed | null>(null);
  const [checkingPlan, setCheckingPlan] = useState(false);
  const plan = directory.data?.plan;
  const full = plan !== undefined && people.length >= plan.limit;
  const [pendingPersonId, setPendingPersonId] = useState<PersonId | null>(null);

  const run = async (mutation: PeopleMutation, failureTitle: string) => {
    const result = await mutate({ environmentId, input: mutation });
    reportPeopleFailure(result, failureTitle);
    return result._tag === "Success";
  };

  /** A pass this server accepts, or undefined after showing what is missing. */
  const requestPass = async () => {
    if (putmanPlus().getStatus().state === "signedOut") {
      setNeed("account");
      return undefined;
    }
    try {
      const { pass } = await readPlan(environmentId);
      setNeed(pass === null ? "plan" : null);
      return pass ?? undefined;
    } catch {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not check your plan`,
          description: gt`Check your connection and try again.`,
        }),
      );
      return undefined;
    }
  };

  const startAdding = async () => {
    if (plan?.needsPass) {
      setCheckingPlan(true);
      const pass = await requestPass();
      setCheckingPlan(false);
      if (pass === undefined) return;
    }
    setDialog({ kind: "add" });
  };

  const addPerson = async (name: string, email: string | null) => {
    // Passes expire within minutes, so the one sent is fetched now, not when the dialog opened.
    const pass = plan?.needsPass ? await requestPass() : undefined;
    if (plan?.needsPass && pass === undefined) return false;
    return run(
      { operation: "add", name, ...(email ? { email } : {}), ...(pass ? { pass } : {}) },
      gt`Could not add ${{ name }}`,
    );
  };

  const createInvite = async (person: PersonSummary) => {
    setPendingPersonId(person.personId);
    const result = await createPairingCredential({
      environmentId,
      input: { personId: person.personId },
    });
    setPendingPersonId(null);
    if (result._tag === "Success") onInviteCreated(result.value);
    else reportPeopleFailure(result, gt`Could not create an invite link`);
  };

  const removePerson = async (person: PersonSummary) => {
    const confirmed = await requestConfirmDialog(
      gt`Remove ${{ name: person.name }}? Their devices are signed out and their invite links stop working. Their threads stay.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    await run(
      { operation: "remove", personId: person.personId },
      gt`Could not remove ${{ name: person.name }}`,
    );
  };

  const toggleShare = (person: PersonSummary, projectId: ProjectId, shared: boolean) =>
    void run(
      { operation: shared ? "share" : "unshare", personId: person.personId, projectId },
      shared ? gt`Could not share the project` : gt`Could not stop sharing the project`,
    );

  return (
    <>
      <FoldedSettingsSection
        id="people"
        title={gt`People`}
        summary={
          people.length === 0
            ? gt`Add people to share projects with them.`
            : gt`${plural(
                { count: people.length },
                {
                  one: part`${{ count: people.length }} person`,
                  other: part`${{ count: people.length }} people`,
                },
              )}`
        }
        control={
          canWrite ? (
            <Button
              size="xs-multiline"
              className="max-w-full"
              variant="outline"
              disabled={checkingPlan || full}
              onClick={() => void startAdding()}
            >
              <PlusIcon className="size-3" />
              <T>Add person</T>
            </Button>
          ) : undefined
        }
      >
        {directory.error ? (
          <div className={ITEM_ROW_CLASSNAME}>
            <p className="text-xs text-destructive">{directory.error}</p>
          </div>
        ) : null}
        {people.length === 0 && directory.data !== null ? (
          <div className={ITEM_ROW_CLASSNAME}>
            <p className="text-xs text-muted-foreground">
              <T>
                A person you add signs in with their own invite link and sees only the projects you
                share with them. Their threads use their own provider sign-ins.
              </T>
            </p>
          </div>
        ) : null}
        {people.map((person) => {
          const shared = new Set(person.sharedProjectIds ?? []);
          const badge = {
            name: person.name,
            initials: initialsOf(person.name, person.email ?? ""),
          };
          const personLinks = pairingLinks.filter((link) => link.personId === person.personId);
          const personSessions = clientSessions.filter(
            (session) => session.personId === person.personId,
          );
          return (
            <div key={person.personId}>
              <div className={ITEM_ROW_CLASSNAME}>
                <div className={ITEM_ROW_INNER_CLASSNAME}>
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <PersonInitials badge={badge} size="md" />
                    <div className="min-w-0 space-y-0.5">
                      <h3 className="truncate text-sm font-medium text-foreground" dir="auto">
                        {person.name}
                      </h3>
                      <p className="truncate text-xs text-muted-foreground">
                        {person.email ? (
                          <>
                            {person.email}
                            <span aria-hidden> · </span>
                          </>
                        ) : null}
                        {gt`${plural(
                          { count: shared.size },
                          {
                            "=0": "No shared projects",
                            one: part`${{ count: shared.size }} shared project`,
                            other: part`${{ count: shared.size }} shared projects`,
                          },
                        )}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!canWrite}
                            aria-label={gt`Projects shared with ${{ name: person.name }}`}
                          />
                        }
                      >
                        <FolderIcon aria-hidden />
                        <T>Projects</T>
                      </MenuTrigger>
                      <MenuPopup align="end" className="max-h-80">
                        <MenuGroup>
                          <MenuGroupLabel>
                            <T>
                              Shared with <Var>{person.name}</Var>
                            </T>
                          </MenuGroupLabel>
                          {projects.length === 0 ? (
                            <MenuItem disabled>
                              <T>No projects yet</T>
                            </MenuItem>
                          ) : (
                            projects.map((project) => (
                              <MenuCheckboxItem
                                key={project.id}
                                checked={shared.has(project.id)}
                                closeOnClick={false}
                                onCheckedChange={(checked) =>
                                  toggleShare(person, project.id, checked)
                                }
                              >
                                <span className="truncate" dir="auto">
                                  {project.title}
                                </span>
                              </MenuCheckboxItem>
                            ))
                          )}
                        </MenuGroup>
                      </MenuPopup>
                    </Menu>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canWrite || pendingPersonId === person.personId}
                      onClick={() => void createInvite(person)}
                    >
                      <LinkIcon aria-hidden />
                      {pendingPersonId === person.personId ? gt`Creating…` : gt`Invite link`}
                    </Button>
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            disabled={!canWrite}
                            aria-label={gt`More actions for ${{ name: person.name }}`}
                          />
                        }
                      >
                        <EllipsisIcon className="size-3.5" />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => setDialog({ kind: "rename", person })}>
                          <PencilIcon />
                          <T>Rename…</T>
                        </MenuItem>
                        <MenuItem variant="destructive" onClick={() => void removePerson(person)}>
                          <Trash2Icon />
                          <T>Remove…</T>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </div>
                </div>
              </div>
              <div className="space-y-0.5 ps-6 pb-2 sm:ps-8">
                <PersonDetail label={gt`ID`} value={person.personId} />
                {person.envFile ? (
                  <>
                    <PersonDetail label={gt`Env file`} value={person.envFile} />
                    <p className="text-xs text-muted-foreground/80">
                      <T>Put their GH_TOKEN and cloud keys in it, one NAME=value per line.</T>
                    </p>
                  </>
                ) : null}
              </div>
              {personLinks.length > 0 || personSessions.length > 0 ? (
                <div className="ps-6 sm:ps-8">{renderAccess(personLinks, personSessions)}</div>
              ) : null}
            </div>
          );
        })}
        {canWrite && people.length > 0 ? <OwnerNameRow environmentId={environmentId} /> : null}
        {full && canWrite ? (
          <div className={ITEM_ROW_CLASSNAME}>
            <p className="text-xs text-muted-foreground">
              {gt`You have the most people one server can hold, ${{ limit: plan.limit }}. Remove someone to add another.`}
            </p>
          </div>
        ) : null}
      </FoldedSettingsSection>
      {/* Outside the fold, which unmounts what it hides. */}
      <StokePlusDialog
        need={need}
        onClose={() => setNeed(null)}
        onRetry={() => void startAdding()}
      />
      <PersonDialogView
        dialog={dialog}
        onClose={() => setDialog(null)}
        onSubmit={async (name, email) => {
          if (dialog === null) return false;
          return dialog.kind === "add"
            ? addPerson(name, email)
            : run(
                { operation: "rename", personId: dialog.person.personId, name },
                gt`Could not rename ${{ name: dialog.person.name }}`,
              );
        }}
      />
    </>
  );
}

/** A value the owner copies to set a person up on the server, such as their env file's path. */
function PersonDetail({ label, value }: { readonly label: string; readonly value: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span className="shrink-0">{label}</span>
      <code className="min-w-0 truncate font-mono text-foreground/80" dir="ltr">
        {value}
      </code>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Copy ${{ label }}`}
        onClick={() => copyToClipboard(value, undefined)}
      >
        {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </Button>
    </div>
  );
}

/** What members call the owner, e.g. on "Ask Austin for help". Empty: "the owner". */
function OwnerNameRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const saved = useOwnerName(environmentId);
  // Follows the saved name until edited, so a change from another device is not undone here.
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const name = draft ?? saved;
  const trimmed = name.trim();
  const canSave = !saving && trimmed !== saved && trimmed.length <= OWNER_NAME_MAX_LENGTH;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    // A failure shows its own toast.
    const ok = await new Promise<boolean>((resolve) =>
      updateSettings(
        { ownerName: trimmed },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
    setSaving(false);
    if (ok) setDraft(null);
  };
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <label className="min-w-0 flex-1 space-y-0.5" htmlFor="owner-name-for-teammates">
          <span className="block text-sm font-medium text-foreground">
            <T>Your name for teammates</T>
          </span>
          <span className="block text-xs text-muted-foreground">
            <T>Shown when they ask you for help. Left empty, they see &quot;the owner&quot;.</T>
          </span>
        </label>
        <form
          className="flex w-full shrink-0 items-center gap-2 sm:w-auto"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Input
            id="owner-name-for-teammates"
            size="sm"
            className="sm:w-44"
            value={name}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={gt`e.g. Austin`}
            dir="auto"
            maxLength={OWNER_NAME_MAX_LENGTH}
            disabled={saving}
          />
          <Button size="xs" variant="outline" type="submit" disabled={!canSave}>
            {saving ? gt`Saving…` : gt({ context: "verb, saves a setting" })`Save`}
          </Button>
        </form>
      </div>
    </div>
  );
}

function PersonDialogView({
  dialog,
  onClose,
  onSubmit,
}: {
  readonly dialog: PersonDialog | null;
  readonly onClose: () => void;
  readonly onSubmit: (name: string, email: string | null) => Promise<boolean>;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [openedFor, setOpenedFor] = useState<PersonDialog | null>(null);
  if (openedFor !== dialog) {
    setOpenedFor(dialog);
    setName(dialog?.kind === "rename" ? dialog.person.name : "");
    setEmail("");
  }
  const adding = dialog?.kind === "add";
  const trimmedName = name.trim();
  const trimmedEmail = email.trim();
  const emailInvalid = trimmedEmail !== "" && !/^[^\s@]+@[^\s@]+$/.test(trimmedEmail);
  const canSubmit = trimmedName !== "" && trimmedName.length <= 80 && !emailInvalid && !saving;
  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    const saved = await onSubmit(trimmedName, adding && trimmedEmail !== "" ? trimmedEmail : null);
    setSaving(false);
    if (saved) onClose();
  };
  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{adding ? gt`Add a person` : gt`Rename person`}</DialogTitle>
          {adding ? (
            <DialogDescription>
              <T>
                Then share projects with them and send them an invite link. They see only the
                projects you share.
              </T>
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              <T>Name</T>
            </span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={gt`e.g. Joelene`}
              dir="auto"
              maxLength={80}
              disabled={saving}
              autoFocus
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                if (event.keyCode === 229) return;
                event.preventDefault();
                void submit();
              }}
            />
          </label>
          {adding ? (
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-foreground">
                <T>Email (optional)</T>
              </span>
              <Input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={saving}
                aria-invalid={emailInvalid}
              />
              {emailInvalid ? (
                <span className="mt-1 block text-xs text-destructive">
                  <T>Enter an email address, or leave it empty.</T>
                </span>
              ) : null}
            </label>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!canSubmit} onClick={() => void submit()}>
            {saving
              ? gt`Saving…`
              : adding
                ? gt({ context: "verb, adds a person" })`Add`
                : gt({ context: "verb, saves a new name" })`Rename`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
