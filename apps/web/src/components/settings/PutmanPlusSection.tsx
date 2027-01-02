import type { EnvironmentId, PutmanPlusDevice } from "@t3tools/contracts";
import { PutmanPlusAuthError, type PutmanPlusAuthErrorCode } from "@t3tools/shared/putmanPlusAuth";
import { PutmanPlusKeyError } from "@t3tools/shared/putmanPlusCrypto";
import { useGT } from "gt-react";
import {
  EllipsisIcon,
  FolderGitIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  LogOutIcon,
  MessagesSquareIcon,
  MonitorSmartphoneIcon,
  RefreshCwIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { initialsOf } from "@t3tools/client-runtime/account-initials";
import {
  cloneSyncedProject,
  forgetSyncedProject,
  putmanPlus,
  putmanPlusDevice,
  usePutmanPlusProjectSuggestions,
  usePutmanPlusStatus,
} from "../../account/putmanPlus";
import {
  forgetAllowedPhone,
  setServerLoginMode,
  undoPhoneDenial,
  useAllowedPhones,
  useLocalServerReachable,
  usePhoneApprovals,
} from "../../account/putmanPlusServerLogins";
import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironments } from "../../state/environments";
import { PutmanPlusChats } from "./PutmanPlusChats";
import { PutmanPlusDisplayName } from "./PutmanPlusDisplayName";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { StokePlusRow } from "./StokePlusRow";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { QRCodeSvg } from "../ui/qr-code";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

type Mode = "signIn" | "signUp" | "confirm" | "forgot" | "reset" | "code";
type Gt = ReturnType<typeof useGT>;

/** `authenticator`: the code being checked came from an authenticator app, not an email. */
function describe(gt: Gt, error: unknown, authenticator = false) {
  const code: PutmanPlusAuthErrorCode | "Other" =
    error instanceof PutmanPlusAuthError ? error.code : "Other";
  switch (code) {
    case "NotAuthorized":
      return authenticator
        ? gt`That password is not right.`
        : gt`The email or password is incorrect.`;
    case "UsernameExists":
      return gt`An account with this email already exists. Sign in instead.`;
    case "CodeMismatch":
      return authenticator
        ? gt`That code is not right. Use the current code from your authenticator app.`
        : gt`That code is not right. Check the email and try again.`;
    case "SessionExpired":
      return gt`Sign-in took too long. Enter your password again.`;
    case "TwoStepUnavailable":
      return gt`Two-step sign-in is not available yet. Try again later.`;
    case "ExpiredCode":
      return gt`That code expired. Send a new one.`;
    case "InvalidPassword":
      return gt`Use a password with at least 10 characters.`;
    case "LimitExceeded":
      return gt`Too many attempts. Wait a few minutes and try again.`;
    case "Network":
      return gt`Could not reach your Stoke account. Check your connection.`;
    default:
      return error instanceof Error && error.message
        ? error.message
        : gt`Something went wrong. Try again.`;
  }
}

/** What a row opens under itself: a form, or the things it manages. */
function RowDetail({ children }: { readonly children: ReactNode }) {
  return <div className="grid gap-3 pt-3 pb-2">{children}</div>;
}

function RowList({ children }: { readonly children: ReactNode }) {
  return <ul className="mt-2 mb-1 divide-y divide-border/50">{children}</ul>;
}

function RowListItem({
  name,
  detail,
  children,
}: {
  readonly name: ReactNode;
  readonly detail: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <li className="flex min-h-10 items-center justify-between gap-3 py-1.5">
      <span className="min-w-0 truncate text-sm">
        {name}
        <span className="text-xs text-muted-foreground">
          {" · "}
          {detail}
        </span>
      </span>
      {children ? <span className="flex shrink-0 items-center gap-1">{children}</span> : null}
    </li>
  );
}

type SignedInWith = (result: { readonly recoveryKey?: string }, password: string) => void;

function SignedOut({ onSignedIn }: { readonly onSignedIn: SignedInWith }) {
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
      } else {
        if (cause instanceof PutmanPlusAuthError && cause.code === "SessionExpired") {
          putmanPlus().cancelSignIn();
          setMode("signIn");
        }
        setError(describe(gt, cause, mode === "code"));
      }
    }
    setBusy(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const signIn = async () => {
      const result = await putmanPlus().signIn(email, password);
      if (!result.needsCode) return onSignedIn(result, password);
      setCode("");
      setMode("code");
      setNotice(gt`Enter the 6-digit code from your authenticator app.`);
    };
    if (mode === "signIn") void run(signIn);
    if (mode === "code")
      void run(async () => onSignedIn(await putmanPlus().confirmSignInCode(code), password));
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
    if (mode === "code") putmanPlus().cancelSignIn();
    setMode(next);
    setError("");
    setNotice("");
  };
  const needsPassword = mode === "signIn" || mode === "signUp" || mode === "reset";
  const needsCode = mode === "confirm" || mode === "reset" || mode === "code";
  const submitLabel = {
    signIn: gt`Sign in`,
    signUp: gt`Create account`,
    confirm: gt`Verify email`,
    forgot: gt`Send reset code`,
    reset: gt`Set new password`,
    code: gt`Sign in`,
  }[mode];
  const codeLabel = mode === "code" ? gt`Authenticator code` : gt`Code from the email`;

  return (
    <div className="@container/plus">
      <div className="grid gap-5 p-4 @min-[36rem]/plus:grid-cols-2 @min-[36rem]/plus:gap-8 @min-[36rem]/plus:p-5">
        <div className="grid content-start gap-3">
          <p className="text-pretty text-sm text-foreground">
            {gt`Sign in to keep your settings, servers and themes in sync on every device.`}
          </p>
          <ul className="grid gap-2 text-xs text-muted-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&>li]:flex [&>li]:items-center [&>li]:gap-2.5">
            <li>
              <Settings2Icon aria-hidden />
              {gt`Settings and themes`}
            </li>
            <li>
              <FolderGitIcon aria-hidden />
              {gt`Servers and project list`}
            </li>
            <li>
              <MessagesSquareIcon aria-hidden />
              {gt`Encrypted chat backups`}
            </li>
            <li>
              <LockKeyholeIcon aria-hidden />
              {gt`Encrypted API keys`}
            </li>
          </ul>
        </div>
        <form className="grid content-start gap-3" onSubmit={submit}>
          {mode !== "confirm" && mode !== "code" && (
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
              placeholder={codeLabel}
              aria-label={codeLabel}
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
          <div className="grid">
            <Button type="submit" disabled={busy}>
              {submitLabel}
            </Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1">
            {mode === "signIn" && (
              <>
                <Button type="button" size="xs" variant="ghost" onClick={() => switchTo("signUp")}>
                  {gt`Create an account`}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => switchTo("forgot")}
                >
                  {gt`Forgot password?`}
                </Button>
              </>
            )}
            {mode !== "signIn" && (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                onClick={() => switchTo("signIn")}
              >
                {gt`Back to sign in`}
              </Button>
            )}
            {mode === "confirm" && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void run(() => putmanPlus().auth.resendCode(email))}
              >
                {gt`Send a new code`}
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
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
  return (
    <SettingsRow
      title={gt`Devices`}
      description={gt`Computers, phones and tablets signed in to this account.`}
      control={
        devices === null ? (
          <Button size="sm" variant="outline" onClick={() => void load()}>
            {gt`Show devices`}
          </Button>
        ) : undefined
      }
    >
      {devices !== null || error ? (
        <>
          {devices !== null && (
            <RowList>
              {devices.map((device) => (
                <RowListItem
                  key={device.id}
                  name={device.name}
                  detail={
                    device.id === putmanPlusDevice().id
                      ? gt`this device`
                      : new Date(device.lastSeenAt).toLocaleDateString()
                  }
                >
                  {device.id !== putmanPlusDevice().id && (
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => void putmanPlus().forgetDevice(device.id).then(load)}
                    >
                      {gt({ context: "verb, removes an item from a list" })`Forget`}
                    </Button>
                  )}
                </RowListItem>
              ))}
            </RowList>
          )}
          {error && (
            <p role="alert" className="py-2 text-sm text-destructive">
              {error}
            </p>
          )}
        </>
      ) : null}
    </SettingsRow>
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
    <SettingsRow
      title={gt`Projects from your other devices`}
      description={gt`Clone one to work on it here.`}
      control={
        environments.length > 1 ? (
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
        ) : undefined
      }
    >
      <RowList>
        {projects.map((project) => (
          <RowListItem key={project.id} name={project.title} detail={project.id}>
            <Button
              size="xs"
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
            <Button size="xs" variant="ghost-muted" onClick={() => forgetSyncedProject(project.id)}>
              {gt({ context: "verb, removes an item from a list" })`Forget`}
            </Button>
          </RowListItem>
        ))}
      </RowList>
      {status && (
        <p role="status" className="py-2 text-xs text-muted-foreground">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingsRow>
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
      className="grid max-w-sm gap-2"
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
    <div className="grid gap-2 bg-warning/8 px-3 py-4 first:rounded-t-xl sm:px-4">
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
      className="grid gap-2 bg-warning/8 px-3 py-4 sm:px-4"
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
      <div className="grid max-w-sm gap-2">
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
      </div>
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

/** Authenticator-app codes at sign-in, so the password alone can't open the account. */
function TwoStepSignIn() {
  const gt = useGT();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{ readonly secret: string; readonly uri: string } | null>(
    null,
  );
  const [turningOff, setTurningOff] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- whether 2-step sign-in is on lives in Cognito; read it when the section opens.
  useEffect(() => {
    let live = true;
    putmanPlus()
      .twoStep.enabled()
      .then(
        (on) => {
          if (live) setEnabled(on);
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, []);
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    action().then(
      () => setBusy(false),
      (cause: unknown) => {
        setError(describe(gt, cause, true));
        setBusy(false);
      },
    );
  };
  const close = () => {
    setSetup(null);
    setTurningOff(false);
    setCode("");
    setPassword("");
    setError("");
  };
  const closed = setup === null && !turningOff;
  const body = (
    <>
      {setup ? (
        <form
          className="grid max-w-md gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              await putmanPlus().twoStep.finish(code);
              close();
              setEnabled(true);
              setNotice(
                gt`Two-step sign-in is on. Devices already signed in stay signed in; use Sign out everywhere to sign them out.`,
              );
            });
          }}
        >
          <p className="text-sm">
            {gt`Scan this with an authenticator app, or enter the setup key by hand. Then enter the 6-digit code it shows.`}
          </p>
          <div className="w-fit rounded-md bg-white p-2">
            <QRCodeSvg
              value={setup.uri}
              size={168}
              level="M"
              marginSize={1}
              title={gt`QR code for your authenticator app`}
            />
          </div>
          <code className="rounded bg-muted px-2 py-1.5 font-mono text-sm break-all select-all">
            {setup.secret}
          </code>
          <p className="text-xs text-muted-foreground">
            {gt`Keep the setup key somewhere safe, like a password manager. If you lose your authenticator, it adds your account to a new one.`}
          </p>
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            value={code}
            onChange={(event) => setCode(event.currentTarget.value)}
            placeholder={gt`Authenticator code`}
            aria-label={gt`Authenticator code`}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {gt`Turn on`}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void navigator.clipboard.writeText(setup.secret)}
            >
              {gt`Copy setup key`}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={close}>
              {gt`Cancel`}
            </Button>
          </div>
        </form>
      ) : turningOff ? (
        <form
          className="grid max-w-md gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              await putmanPlus().twoStep.turnOff(password);
              close();
              setEnabled(false);
            });
          }}
        >
          <p className="text-sm">{gt`Enter your password to turn off two-step sign-in.`}</p>
          <Input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
            placeholder={gt`Password`}
            aria-label={gt`Password`}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="destructive" disabled={busy}>
              {gt`Turn off`}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={close}>
              {gt`Cancel`}
            </Button>
          </div>
        </form>
      ) : null}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
  return (
    <SettingsRow
      title={gt`Two-step sign-in`}
      description={
        enabled
          ? gt`On. Signing in on a new device takes your password and a code from your authenticator app.`
          : gt`Ask for a code from an authenticator app when you sign in on a new device, so your password alone can't open your account, its API keys or your servers.`
      }
      control={
        closed && enabled !== null ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            aria-label={enabled ? gt`Turn off two-step sign-in` : gt`Turn on two-step sign-in`}
            onClick={() =>
              enabled
                ? setTurningOff(true)
                : run(async () => setSetup(await putmanPlus().twoStep.begin()))
            }
          >
            {enabled ? gt`Turn off` : gt`Turn on`}
          </Button>
        ) : undefined
      }
    >
      {closed && !notice && !error ? null : <RowDetail>{body}</RowDetail>}
    </SettingsRow>
  );
}

/** How other devices signed in to PutmanPlus get onto your servers. */
function ServerSignIn() {
  const gt = useGT();
  const localReachable = useLocalServerReachable();
  const { mode, denied, automaticElsewhere } = usePhoneApprovals();
  const allowed = useAllowedPhones();
  const modes = [
    { value: "ask", label: gt`Ask on this computer` },
    { value: "automatic", label: gt`Allow automatically` },
  ] as const;
  return (
    <SettingsRow
      title={gt`New phones`}
      description={
        mode === "ask"
          ? gt`A phone or tablet signed in to your Stoke account connects to your servers after you allow it here. Each phone asks once per computer.`
          : gt`Phones and tablets signed in to your Stoke account connect to your servers automatically while Stoke is open here, without asking. Anyone who knows your password could too, unless two-step sign-in is on.`
      }
      status={
        automaticElsewhere || localReachable === false ? (
          <div className="grid max-w-2xl gap-1 text-pretty">
            {automaticElsewhere && (
              <p>
                {gt`${{ computer: automaticElsewhere }} lets new phones in automatically. This computer still asks: automatic is chosen on each computer.`}
              </p>
            )}
            {localReachable === false && (
              <p>
                {gt`This computer's own server only accepts connections from this computer, so they skip it. To include it, turn on network access or Tailscale HTTPS under Sharing & access.`}
              </p>
            )}
          </div>
        ) : undefined
      }
      control={
        <Select
          value={mode}
          onValueChange={(value) => {
            if (value === "ask" || value === "automatic") setServerLoginMode(value);
          }}
          items={modes.map((option) => ({ value: option.value, label: option.label }))}
        >
          <SelectTrigger size="sm" aria-label={gt`New phones`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {modes.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    >
      {allowed.length > 0 || denied.length > 0 ? (
        <RowList>
          {allowed.map((phone) => (
            <RowListItem
              key={`allowed:${phone.deviceId}`}
              name={phone.deviceName}
              detail={gt`Allowed ${{ date: new Date(phone.allowedAt).toLocaleDateString() }}`}
            >
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => forgetAllowedPhone(phone.deviceId)}
              >
                {gt({ context: "verb, removes an item from a list" })`Forget`}
              </Button>
            </RowListItem>
          ))}
          {denied.map((phone) => (
            <RowListItem
              key={`denied:${phone.deviceId}`}
              name={phone.deviceName}
              detail={gt`Denied on ${{ computer: phone.computer }}`}
            >
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => undoPhoneDenial(phone.deviceId)}
              >
                {gt`Ask again`}
              </Button>
            </RowListItem>
          ))}
        </RowList>
      ) : null}
    </SettingsRow>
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
  const name = displayName.trim();
  const signOutEverywhere = async () => {
    const confirmed = await requestConfirmDialog(
      gt`Sign out everywhere? Every device signed in to this account signs out right away.`,
      { variant: "destructive" },
    );
    if (confirmed) act(() => putmanPlus().signOutEverywhere());
  };
  return (
    <>
      <div className="px-3 py-3 sm:px-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span
            aria-hidden
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/12 text-xs font-semibold tracking-wide text-primary ring-1 ring-primary/20 ring-inset"
          >
            {initialsOf(name, email)}
          </span>
          <div className="min-w-0 flex-1 basis-48">
            <p className="truncate text-sm font-medium" dir="auto">
              {name || email}
            </p>
            <p role="status" className="text-xs text-muted-foreground wrap-break-word">
              {name ? `${email} · ${label}` : label}
            </p>
          </div>
          <div className="ms-auto flex items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              disabled={state?.state === "syncing"}
              onClick={() => act(() => putmanPlus().sync())}
            >
              <RefreshCwIcon aria-hidden />
              {gt`Sync now`}
            </Button>
            <Menu>
              <MenuTrigger
                render={<Button size="icon-sm" variant="ghost" aria-label={gt`Account actions`} />}
              >
                <EllipsisIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => setChanging(true)}>
                  <KeyRoundIcon aria-hidden />
                  {gt`Change password`}
                </MenuItem>
                {state?.keys === "ready" && (
                  <MenuItem
                    onClick={() =>
                      act(async () => onRecoveryKey(await putmanPlus().newRecoveryKey()))
                    }
                  >
                    <LockKeyholeIcon aria-hidden />
                    {gt`New recovery key`}
                  </MenuItem>
                )}
                <MenuSeparator />
                <MenuItem onClick={() => act(() => putmanPlus().signOut())}>
                  <LogOutIcon aria-hidden />
                  {gt`Sign out`}
                </MenuItem>
                <MenuItem onClick={() => void signOutEverywhere()}>
                  <MonitorSmartphoneIcon aria-hidden />
                  {gt`Sign out everywhere`}
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => setConfirmDelete(true)}>
                  <Trash2Icon aria-hidden />
                  {gt`Delete account`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        </div>
        {error && (
          <p role="alert" className="pt-2 text-sm text-destructive">
            {error}
          </p>
        )}
        {changing && (
          <RowDetail>
            <ChangePassword onDone={() => setChanging(false)} />
          </RowDetail>
        )}
      </div>
      {state && state.keys !== "ready" && (
        <UnlockKeys
          knownPassword={knownPassword}
          missing={state.keys === "missing"}
          onRecoveryKey={onRecoveryKey}
        />
      )}
      {/* A name synced from another device replaces the field's text. */}
      <PutmanPlusDisplayName key={displayName} saved={displayName} />
      <StokePlusRow />
      <TwoStepSignIn />
      {state?.keys === "ready" && <ServerSignIn />}
      {state?.keys === "ready" && <PutmanPlusChats />}
      <SyncedProjects />
      <Devices />
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Delete your Stoke account?`}</AlertDialogTitle>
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
    </>
  );
}

/**
 * Signing in outside Settings. Stays up after the sign-in when there is a recovery key to save,
 * because it is never shown again.
 */
export function AccountSignIn({ onDone }: { readonly onDone: () => void }) {
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  return (
    <SettingsGroup>
      {recoveryKey === null ? (
        <SignedOut
          onSignedIn={(result) =>
            result.recoveryKey ? setRecoveryKey(result.recoveryKey) : onDone()
          }
        />
      ) : (
        <RecoveryKeyNotice recoveryKey={recoveryKey} onDone={onDone} />
      )}
    </SettingsGroup>
  );
}

export function PutmanPlusSection() {
  const gt = useGT();
  const status = usePutmanPlusStatus();
  // Held only in memory: shown once, and the password rewraps keys after a reset.
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const content = (
    <>
      {recoveryKey && status.state !== "signedOut" && (
        <RecoveryKeyNotice recoveryKey={recoveryKey} onDone={() => setRecoveryKey(null)} />
      )}
      {status.state === "signedOut" ? (
        <SignedOut
          onSignedIn={(result, typed) => {
            setPassword(typed);
            setRecoveryKey(result.recoveryKey ?? null);
          }}
        />
      ) : (
        <SignedIn email={status.email} knownPassword={password} onRecoveryKey={setRecoveryKey} />
      )}
    </>
  );
  return (
    <SettingsSection id="putmanplus" title={gt`Stoke account`}>
      {content}
    </SettingsSection>
  );
}
