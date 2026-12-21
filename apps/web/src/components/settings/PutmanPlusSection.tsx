import type { EnvironmentId, PutmanPlusDevice } from "@t3tools/contracts";
import { PutmanPlusAuthError, type PutmanPlusAuthErrorCode } from "@t3tools/shared/putmanPlusAuth";
import { PutmanPlusKeyError } from "@t3tools/shared/putmanPlusCrypto";
import { useGT } from "gt-react";
import { useState, type FormEvent } from "react";
import {
  cloneSyncedProject,
  forgetSyncedProject,
  putmanPlus,
  putmanPlusDevice,
  usePutmanPlusProjectSuggestions,
  usePutmanPlusStatus,
} from "../../account/putmanPlus";
import { useLocalServerReachable } from "../../account/putmanPlusServerLogins";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironments } from "../../state/environments";
import { PutmanPlusChats } from "./PutmanPlusChats";
import { PutmanPlusDisplayName } from "./PutmanPlusDisplayName";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

type Mode = "signIn" | "signUp" | "confirm" | "forgot" | "reset";
type Gt = ReturnType<typeof useGT>;

function describe(gt: Gt, error: unknown) {
  const code: PutmanPlusAuthErrorCode | "Other" =
    error instanceof PutmanPlusAuthError ? error.code : "Other";
  switch (code) {
    case "NotAuthorized":
      return gt`The email or password is incorrect.`;
    case "UsernameExists":
      return gt`An account with this email already exists. Sign in instead.`;
    case "CodeMismatch":
      return gt`That code is not right. Check the email and try again.`;
    case "ExpiredCode":
      return gt`That code expired. Send a new one.`;
    case "InvalidPassword":
      return gt`Use a password with at least 10 characters.`;
    case "LimitExceeded":
      return gt`Too many attempts. Wait a few minutes and try again.`;
    case "Network":
      return gt`Could not reach PutmanPlus. Check your connection.`;
    default:
      return error instanceof Error && error.message
        ? error.message
        : gt`Something went wrong. Try again.`;
  }
}

type SignedInWith = (result: { readonly recoveryKey?: string }, password: string) => void;

function SignedOut({
  optional,
  onSignedIn,
}: {
  readonly optional: boolean;
  readonly onSignedIn: SignedInWith;
}) {
  const gt = useGT();
  const [mode, setMode] = useState<Mode>("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (cause) {
      if (cause instanceof PutmanPlusAuthError && cause.code === "UserNotConfirmed") {
        await putmanPlus()
          .auth.resendCode(email)
          .catch(() => undefined);
        setMode("confirm");
        setNotice(gt`Enter the code we emailed to ${{ email }}.`);
      } else setError(describe(gt, cause));
    }
    setBusy(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const signIn = async () => onSignedIn(await putmanPlus().signIn(email, password), password);
    if (mode === "signIn") void run(signIn);
    if (mode === "signUp")
      void run(async () => {
        await putmanPlus().auth.signUp(email, password);
        setMode("confirm");
        setNotice(gt`Enter the code we emailed to ${{ email }}.`);
      });
    if (mode === "confirm")
      void run(async () => {
        await putmanPlus().auth.confirmSignUp(email, code);
        await signIn();
      });
    if (mode === "forgot")
      void run(async () => {
        await putmanPlus().auth.forgotPassword(email);
        setCode("");
        setPassword("");
        setMode("reset");
        setNotice(gt`If ${{ email }} has an account, we emailed it a reset code.`);
      });
    if (mode === "reset")
      void run(async () => {
        await putmanPlus().auth.confirmForgotPassword(email, code, password);
        await signIn();
      });
  }

  const switchTo = (next: Mode) => {
    setMode(next);
    setError("");
    setNotice("");
  };
  const needsPassword = mode === "signIn" || mode === "signUp" || mode === "reset";
  const needsCode = mode === "confirm" || mode === "reset";
  const submitLabel = {
    signIn: gt`Sign in`,
    signUp: gt`Create account`,
    confirm: gt`Verify email`,
    forgot: gt`Send reset code`,
    reset: gt`Set new password`,
  }[mode];

  return (
    <form className="grid gap-3" onSubmit={submit}>
      <p className="text-sm text-muted-foreground">
        {optional
          ? gt`Optional: sign in to keep your settings, servers and themes in sync on every device.`
          : gt`Sign in to keep your settings, servers and themes in sync on every device.`}
      </p>
      {mode !== "confirm" && (
        <Input
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.currentTarget.value)}
          placeholder={gt`Email`}
          aria-label={gt`Email`}
        />
      )}
      {needsCode && (
        <Input
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          value={code}
          onChange={(event) => setCode(event.currentTarget.value)}
          placeholder={gt`Code from the email`}
          aria-label={gt`Code from the email`}
        />
      )}
      {needsPassword && (
        <Input
          type="password"
          autoComplete={mode === "signIn" ? "current-password" : "new-password"}
          required
          minLength={mode === "signIn" ? undefined : 10}
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
          placeholder={mode === "reset" ? gt`New password` : gt`Password`}
          aria-label={mode === "reset" ? gt`New password` : gt`Password`}
        />
      )}
      {(mode === "signUp" || mode === "reset") && (
        <p className="text-xs text-muted-foreground">{gt`At least 10 characters.`}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {submitLabel}
        </Button>
        {mode === "signIn" && (
          <>
            <Button type="button" size="sm" variant="ghost" onClick={() => switchTo("signUp")}>
              {gt`Create an account`}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => switchTo("forgot")}>
              {gt`Forgot password?`}
            </Button>
          </>
        )}
        {mode === "confirm" && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void run(() => putmanPlus().auth.resendCode(email))}
          >
            {gt`Send a new code`}
          </Button>
        )}
        {mode !== "signIn" && (
          <Button type="button" size="sm" variant="ghost" onClick={() => switchTo("signIn")}>
            {gt`Back to sign in`}
          </Button>
        )}
      </div>
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function Devices() {
  const gt = useGT();
  const [devices, setDevices] = useState<readonly PutmanPlusDevice[] | null>(null);
  const [error, setError] = useState("");
  const load = () =>
    putmanPlus()
      .devices()
      .then(setDevices, (cause: unknown) => setError(describe(gt, cause)));
  if (devices === null)
    return (
      <Button size="sm" variant="ghost" onClick={() => void load()}>
        {gt`Show devices`}
      </Button>
    );
  return (
    <div className="grid gap-1">
      <h3 className="text-sm font-medium">{gt`Devices`}</h3>
      <ul className="grid gap-1 text-sm">
        {devices.map((device) => (
          <li key={device.id} className="flex items-center justify-between gap-2">
            <span>
              {device.name}
              {device.id === putmanPlusDevice().id ? ` (${gt`this device`})` : ""}
              <span className="text-muted-foreground">
                {" · "}
                {new Date(device.lastSeenAt).toLocaleDateString()}
              </span>
            </span>
            {device.id !== putmanPlusDevice().id && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void putmanPlus().forgetDevice(device.id).then(load)}
              >
                {gt({ context: "verb, removes an item from a list" })`Forget`}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function SyncedProjects() {
  const gt = useGT();
  const projects = usePutmanPlusProjectSuggestions();
  const { environments } = useEnvironments();
  const [chosen, setChosen] = useState<EnvironmentId | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const target =
    environments.find((environment) => environment.environmentId === chosen) ?? environments[0];
  // Keep the clone status on screen after its project leaves the list.
  if ((projects.length === 0 && !status) || !target) return null;
  return (
    <div className="grid gap-2">
      <h3 className="text-sm font-medium">{gt`Projects from your other devices`}</h3>
      {environments.length > 1 && (
        <Select
          value={target.environmentId}
          onValueChange={(value) => {
            if (value) setChosen(value);
          }}
          items={environments.map((environment) => ({
            value: environment.environmentId,
            label: environment.label,
          }))}
        >
          <SelectTrigger size="sm" aria-label={gt`Machine to clone projects to`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {environments.map((environment) => (
              <SelectItem key={environment.environmentId} value={environment.environmentId}>
                {environment.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
      <ul className="grid gap-1 text-sm">
        {projects.map((project) => (
          <li key={project.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">
              {project.title}
              <span className="text-muted-foreground">
                {" · "}
                {project.id}
              </span>
            </span>
            <span className="flex shrink-0 gap-1">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setError("");
                  cloneSyncedProject(project, target.environmentId).then(
                    (path) => setStatus(gt`Cloning into ${{ path }}…`),
                    (cause: unknown) => setError(describe(gt, cause)),
                  );
                }}
              >
                {gt`Clone here`}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => forgetSyncedProject(project.id)}>
                {gt({ context: "verb, removes an item from a list" })`Forget`}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {status && (
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function ChangePassword({ onDone }: { readonly onDone: () => void }) {
  const gt = useGT();
  const [previous, setPrevious] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        putmanPlus()
          .changePassword(previous, next)
          .then(onDone, (cause: unknown) => {
            setError(describe(gt, cause));
            setBusy(false);
          });
      }}
    >
      <Input
        type="password"
        autoComplete="current-password"
        required
        value={previous}
        onChange={(event) => setPrevious(event.currentTarget.value)}
        placeholder={gt`Current password`}
        aria-label={gt`Current password`}
      />
      <Input
        type="password"
        autoComplete="new-password"
        required
        minLength={10}
        value={next}
        onChange={(event) => setNext(event.currentTarget.value)}
        placeholder={gt`New password`}
        aria-label={gt`New password`}
      />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {gt`Change password`}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {gt`Cancel`}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function RecoveryKeyNotice({
  recoveryKey,
  onDone,
}: {
  readonly recoveryKey: string;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const [saved, setSaved] = useState(false);
  return (
    <div className="grid gap-2 rounded-md border border-warning/40 bg-warning/8 p-3">
      <h3 className="text-sm font-medium">{gt`Save your recovery key`}</h3>
      <p className="text-sm text-muted-foreground">
        {gt`Your API keys are encrypted so only your devices can read them. If you forget your password, this key is the only way to get them back. Store it somewhere safe, like a password manager.`}
      </p>
      <code className="rounded bg-muted px-2 py-1.5 font-mono text-sm break-all select-all">
        {recoveryKey}
      </code>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => void navigator.clipboard.writeText(recoveryKey).then(() => setSaved(true))}
        >
          {gt`Copy`}
        </Button>
        <Button size="sm" onClick={onDone}>
          {gt`I saved it`}
        </Button>
        {saved && (
          <span role="status" className="text-sm text-muted-foreground">
            {gt`Copied`}
          </span>
        )}
      </div>
    </div>
  );
}

/** Asks for what opens the account key on this device: the password, or the recovery key. */
function UnlockKeys({
  knownPassword,
  missing,
  onRecoveryKey,
}: {
  readonly knownPassword: string;
  readonly missing: boolean;
  readonly onRecoveryKey: (recoveryKey: string) => void;
}) {
  const gt = useGT();
  const [password, setPassword] = useState(knownPassword);
  const [recoveryKey, setRecoveryKey] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    action().then(
      () => setBusy(false),
      (cause: unknown) => {
        setError(
          cause instanceof PutmanPlusKeyError
            ? useRecovery
              ? gt`That recovery key does not match this account.`
              : gt`That password does not open your keys. Use your recovery key instead.`
            : describe(gt, cause),
        );
        if (!useRecovery && cause instanceof PutmanPlusKeyError) setUseRecovery(true);
        setBusy(false);
      },
    );
  };
  return (
    <form
      className="grid gap-2 rounded-md border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (missing)
          run(async () => {
            const result = await putmanPlus().setUpKeys(password);
            if (result.recoveryKey) onRecoveryKey(result.recoveryKey);
          });
        else if (useRecovery && recoveryKey)
          run(() => putmanPlus().unlockWithRecoveryKey(recoveryKey, password));
        else run(() => putmanPlus().unlock(password));
      }}
    >
      <h3 className="text-sm font-medium">
        {missing ? gt`Turn on encrypted sync` : gt`Unlock your API keys`}
      </h3>
      <p className="text-sm text-muted-foreground">
        {missing
          ? gt`Enter your password to create the key that encrypts your API keys.`
          : useRecovery
            ? gt`Your password changed. Enter your recovery key to unlock your synced API keys.`
            : gt`Enter your password to unlock your synced API keys on this device.`}
      </p>
      <Input
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(event) => setPassword(event.currentTarget.value)}
        placeholder={gt`Password`}
        aria-label={gt`Password`}
      />
      {useRecovery && (
        <Input
          required
          autoComplete="off"
          spellCheck={false}
          value={recoveryKey}
          onChange={(event) => setRecoveryKey(event.currentTarget.value)}
          placeholder={gt`Recovery key`}
          aria-label={gt`Recovery key`}
          font="mono"
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {missing ? gt`Turn on` : gt`Unlock`}
        </Button>
        {!missing && !useRecovery && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setUseRecovery(true)}>
            {gt`Use recovery key`}
          </Button>
        )}
        {!missing && (
          <Button
            type="button"
            size="sm"
            variant="ghost-destructive"
            onClick={() => setConfirmReset(true)}
          >
            {gt`Lost both? Start over`}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Start over with new keys?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {gt`API keys synced so far cannot be recovered. Keys saved on this device are uploaded again, and your other devices must unlock with your password.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              variant="destructive"
              disabled={!password}
              onClick={() => {
                setConfirmReset(false);
                run(async () => onRecoveryKey(await putmanPlus().resetEncryption(password)));
              }}
            >
              {gt`Start over`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </form>
  );
}

/** How other devices signed in to PutmanPlus get onto your servers. */
function ServerSignIn() {
  const gt = useGT();
  const localReachable = useLocalServerReachable();
  return (
    <div className="grid gap-1">
      <h3 className="text-sm font-medium">{gt`Server sign-in`}</h3>
      <p className="text-sm text-muted-foreground">
        {gt`Phones and tablets signed in to PutmanPlus connect to your servers automatically while PutmanCode is open here.`}
      </p>
      {localReachable === false && (
        <p className="text-sm text-muted-foreground">
          {gt`This computer's own server only accepts connections from this computer, so they skip it. To include it, turn on network access or Tailscale HTTPS under Connections.`}
        </p>
      )}
    </div>
  );
}

function SignedIn({
  email,
  knownPassword,
  onRecoveryKey,
}: {
  readonly email: string;
  readonly knownPassword: string;
  readonly onRecoveryKey: (recoveryKey: string) => void;
}) {
  const gt = useGT();
  const status = usePutmanPlusStatus();
  const displayName = useClientSettings((settings) => settings.accountDisplayName);
  const [changing, setChanging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const act = (action: () => Promise<unknown>) => {
    setError("");
    action().catch((cause: unknown) => setError(describe(gt, cause)));
  };
  const state = status.state === "signedOut" ? null : status;
  const label =
    state?.state === "syncing"
      ? gt`Syncing…`
      : state?.state === "offline"
        ? gt`Offline. Changes sync when you reconnect.`
        : state?.state === "error"
          ? gt`Sync failed: ${{ reason: state.error ?? "" }}`
          : state?.lastSyncedAt
            ? gt`Synced at ${{ time: new Date(state.lastSyncedAt).toLocaleTimeString() }}`
            : gt`Synced`;
  return (
    <div className="grid gap-3">
      <p className="text-sm">{gt`Signed in as ${{ email }}`}</p>
      <p role="status" className="text-sm text-muted-foreground">
        {label}
      </p>
      {/* A name synced from another device replaces the field's text. */}
      <PutmanPlusDisplayName key={displayName} saved={displayName} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => act(() => putmanPlus().sync())}>
          {gt`Sync now`}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setChanging((open) => !open)}>
          {gt`Change password`}
        </Button>
        {state?.keys === "ready" && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => act(async () => onRecoveryKey(await putmanPlus().newRecoveryKey()))}
          >
            {gt`New recovery key`}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => act(() => putmanPlus().signOut())}>
          {gt`Sign out`}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => act(() => putmanPlus().signOutEverywhere())}
        >
          {gt`Sign out everywhere`}
        </Button>
        <Button size="sm" variant="ghost-destructive" onClick={() => setConfirmDelete(true)}>
          {gt`Delete account`}
        </Button>
      </div>
      {state && state.keys !== "ready" && (
        <UnlockKeys
          knownPassword={knownPassword}
          missing={state.keys === "missing"}
          onRecoveryKey={onRecoveryKey}
        />
      )}
      {changing && <ChangePassword onDone={() => setChanging(false)} />}
      <SyncedProjects />
      {state?.keys === "ready" && <ServerSignIn />}
      {state?.keys === "ready" && <PutmanPlusChats />}
      <div>
        <Devices />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Delete your PutmanPlus account?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {gt`This permanently deletes the account and everything synced to it. Settings already on this device stay here.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmDelete(false);
                act(() => putmanPlus().deleteAccount());
              }}
            >
              {gt`Delete account`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

export function PutmanPlusSection({ optional = false }: { readonly optional?: boolean }) {
  const gt = useGT();
  const status = usePutmanPlusStatus();
  // Held only in memory: shown once, and the password rewraps keys after a reset.
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  return (
    <section id="putmanplus" className="grid gap-3 rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">
        {optional ? gt`PutmanPlus (optional)` : "PutmanPlus"}
      </h2>
      {recoveryKey && status.state !== "signedOut" && (
        <RecoveryKeyNotice recoveryKey={recoveryKey} onDone={() => setRecoveryKey(null)} />
      )}
      {status.state === "signedOut" ? (
        <SignedOut
          optional={optional}
          onSignedIn={(result, typed) => {
            setPassword(typed);
            setRecoveryKey(result.recoveryKey ?? null);
          }}
        />
      ) : (
        <SignedIn email={status.email} knownPassword={password} onRecoveryKey={setRecoveryKey} />
      )}
    </section>
  );
}
