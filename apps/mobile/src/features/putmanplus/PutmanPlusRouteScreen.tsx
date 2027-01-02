import { useAtomValue } from "@effect/atom-react";
import type { PutmanPlusDevice } from "@t3tools/contracts";
import { PutmanPlusAuthError } from "@t3tools/shared/putmanPlusAuth";
import { PutmanPlusKeyError } from "@t3tools/shared/putmanPlusCrypto";
import { useNavigation } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { environmentCatalog } from "../../connection/catalog";
import {
  connectMyServers,
  useServerLoginApproval,
  useServerLoginStatus,
} from "./putmanPlusServerLogins";
import { TotpQrCode } from "./TotpQrCode";
import {
  phoneDeviceId,
  putmanPlus,
  useChatBackups,
  useKeyProgress,
  usePutmanPlusStatus,
  withKeyProgress,
} from "./putmanPlus";

type Gt = ReturnType<typeof useGT>;
type Mode = "signIn" | "signUp" | "confirm" | "forgot" | "reset" | "code";

const TWO_STEP_SYMBOL = { ios: "lock.shield", android: "lock" } as const;

/** `authenticator`: the code being checked came from an authenticator app, not an email. */
function describe(gt: Gt, error: unknown, authenticator = false) {
  const code = error instanceof PutmanPlusAuthError ? error.code : "Other";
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
      return gt`Something went wrong. Try again.`;
  }
}

function Field(props: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly editable: boolean;
  readonly kind: "email" | "password" | "newPassword" | "code" | "text";
}) {
  const secure = props.kind === "password" || props.kind === "newPassword";
  return (
    <TextInput
      accessibilityLabel={props.label}
      placeholder={props.label}
      className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
      placeholderTextColorClassName="accent-foreground-muted"
      autoCapitalize={props.kind === "text" ? "characters" : "none"}
      autoCorrect={false}
      secureTextEntry={secure}
      keyboardType={
        props.kind === "email" ? "email-address" : props.kind === "code" ? "number-pad" : "default"
      }
      textContentType={
        props.kind === "email"
          ? "emailAddress"
          : props.kind === "password"
            ? "password"
            : props.kind === "newPassword"
              ? "newPassword"
              : props.kind === "code"
                ? "oneTimeCode"
                : "none"
      }
      autoComplete={
        props.kind === "email"
          ? "email"
          : props.kind === "password"
            ? "current-password"
            : props.kind === "newPassword"
              ? "new-password"
              : props.kind === "code"
                ? "one-time-code"
                : "off"
      }
      editable={props.editable}
      value={props.value}
      onChangeText={props.onChangeText}
    />
  );
}

function Message(props: { readonly tone: "error" | "notice"; readonly text: string }) {
  if (!props.text) return null;
  return (
    <Text
      selectable
      accessibilityLiveRegion="polite"
      className={
        props.tone === "error" ? "text-sm text-danger-foreground" : "text-sm text-foreground-muted"
      }
    >
      {props.text}
    </Text>
  );
}

function KeyProgress() {
  const gt = useGT();
  const progress = useKeyProgress();
  if (progress === null) return null;
  return (
    <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
      {gt`Unlocking your encryption key: ${{ percent: Math.round(progress * 100) }}%. Phones take a while for this, once per sign-in.`}
    </Text>
  );
}

function SignedOut(props: {
  readonly onRecoveryKey: (recoveryKey: string) => void;
  readonly onSignedIn?: () => void;
}) {
  const gt = useGT();
  const [mode, setMode] = useState<Mode>("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const run = async (action: () => Promise<void>) => {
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
  };

  const finish = (result: { readonly recoveryKey?: string }) => {
    if (result.recoveryKey) props.onRecoveryKey(result.recoveryKey);
    else props.onSignedIn?.();
  };
  const signIn = async () => {
    const result = await withKeyProgress(() => putmanPlus().signIn(email.trim(), password));
    if (result.needsCode) {
      setCode("");
      setMode("code");
      setNotice(gt`Enter the 6-digit code from your authenticator app.`);
      return;
    }
    finish(result);
  };
  const submit = () => {
    if (busy) return;
    if (mode === "signIn") void run(signIn);
    if (mode === "code")
      void run(async () => {
        const result = await withKeyProgress(() => putmanPlus().confirmSignInCode(code));
        finish(result);
      });
    if (mode === "signUp")
      void run(async () => {
        await putmanPlus().auth.signUp(email.trim(), password);
        setMode("confirm");
        setNotice(gt`Enter the code we emailed to ${{ email }}.`);
      });
    if (mode === "confirm")
      void run(async () => {
        await putmanPlus().auth.confirmSignUp(email.trim(), code.trim());
        await signIn();
      });
    if (mode === "forgot")
      void run(async () => {
        await putmanPlus().auth.forgotPassword(email.trim());
        setCode("");
        setPassword("");
        setMode("reset");
        setNotice(gt`If ${{ email }} has an account, we emailed it a reset code.`);
      });
    if (mode === "reset")
      void run(async () => {
        await putmanPlus().auth.confirmForgotPassword(email.trim(), code.trim(), password);
        await signIn();
      });
  };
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

  return (
    <View className="gap-3">
      <Text className="text-sm text-foreground-muted">
        {gt`Sign in to keep your settings, servers and chat backups the same on your phone, tablet and computers.`}
      </Text>
      {mode === "code" ? null : (
        <Field
          label={gt`Email`}
          kind="email"
          value={email}
          onChangeText={setEmail}
          editable={!busy}
        />
      )}
      {needsCode ? (
        <Field
          label={mode === "code" ? gt`Authenticator code` : gt`Code`}
          kind="code"
          value={code}
          onChangeText={setCode}
          editable={!busy}
        />
      ) : null}
      {needsPassword ? (
        <Field
          label={mode === "reset" ? gt`New password` : gt`Password`}
          kind={mode === "signIn" ? "password" : "newPassword"}
          value={password}
          onChangeText={setPassword}
          editable={!busy}
        />
      ) : null}
      <Message tone="notice" text={notice} />
      <Message tone="error" text={error} />
      <KeyProgress />
      <Button
        label={submitLabel}
        tone="primary"
        fullWidth
        loading={busy}
        disabled={busy || !email.trim() || (needsPassword && !password) || (needsCode && !code)}
        onPress={submit}
      />
      <View className="flex-row flex-wrap justify-center gap-2">
        {mode === "signIn" ? (
          <>
            <Button
              label={gt`Create an account`}
              tone="text"
              size="compact"
              onPress={() => switchTo("signUp")}
            />
            <Button
              label={gt`Forgot password?`}
              tone="text"
              size="compact"
              onPress={() => switchTo("forgot")}
            />
          </>
        ) : (
          <Button
            label={gt`Back to sign in`}
            tone="text"
            size="compact"
            onPress={() => switchTo("signIn")}
          />
        )}
        {mode === "confirm" ? (
          <Button
            label={gt`Send a new code`}
            tone="text"
            size="compact"
            disabled={busy}
            onPress={() =>
              void run(async () => {
                await putmanPlus().auth.resendCode(email.trim());
                setNotice(gt`Enter the code we emailed to ${{ email }}.`);
              })
            }
          />
        ) : null}
      </View>
    </View>
  );
}

function RecoveryKeyNotice(props: { readonly recoveryKey: string; readonly onDone: () => void }) {
  const gt = useGT();
  return (
    <View className="gap-3 rounded-2xl border border-border-subtle p-4">
      <Text className="text-base font-semibold text-foreground">{gt`Save your recovery key`}</Text>
      <Text className="text-sm text-foreground-muted">
        {gt`If you forget your password, this key is the only way to read your encrypted API keys and chat backups. Store it somewhere safe; it is shown only once.`}
      </Text>
      <Text selectable className="font-mono text-sm text-foreground">
        {props.recoveryKey}
      </Text>
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button
          label={gt`Copy`}
          tone="secondary"
          size="compact"
          onPress={() => void Clipboard.setStringAsync(props.recoveryKey).catch(() => undefined)}
        />
        <Button label={gt`I saved it`} tone="primary" size="compact" onPress={props.onDone} />
      </View>
    </View>
  );
}

function Unlock(props: {
  readonly missing: boolean;
  readonly onRecoveryKey: (recoveryKey: string) => void;
}) {
  const gt = useGT();
  const [password, setPassword] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = () => {
    setBusy(true);
    setError("");
    const plus = putmanPlus();
    const action = props.missing
      ? async () => {
          const result = await plus.setUpKeys(password);
          if (result.recoveryKey) props.onRecoveryKey(result.recoveryKey);
        }
      : useRecovery
        ? () => plus.unlockWithRecoveryKey(recoveryKey, password)
        : () => plus.unlock(password);
    withKeyProgress(action).then(
      () => setBusy(false),
      (cause: unknown) => {
        const wrongKey = cause instanceof PutmanPlusKeyError;
        setError(
          wrongKey
            ? useRecovery
              ? gt`That recovery key does not match this account.`
              : gt`That password does not open your keys. Use your recovery key instead.`
            : describe(gt, cause),
        );
        if (wrongKey && !useRecovery) setUseRecovery(true);
        setBusy(false);
      },
    );
  };
  return (
    <View className="gap-3 rounded-2xl border border-border-subtle p-4">
      <Text className="text-base font-semibold text-foreground">
        {props.missing ? gt`Turn on encrypted sync` : gt`Unlock encrypted sync`}
      </Text>
      <Text className="text-sm text-foreground-muted">
        {props.missing
          ? gt`Enter your password to create the key that encrypts your API keys and chat backups.`
          : useRecovery
            ? gt`Your password changed. Enter your recovery key and your current password.`
            : gt`Enter your password to read your chat backups on this phone.`}
      </Text>
      <Field
        label={gt`Password`}
        kind="password"
        value={password}
        onChangeText={setPassword}
        editable={!busy}
      />
      {useRecovery ? (
        <Field
          label={gt`Recovery key`}
          kind="text"
          value={recoveryKey}
          onChangeText={setRecoveryKey}
          editable={!busy}
        />
      ) : null}
      <Message tone="error" text={error} />
      <KeyProgress />
      <View className="flex-row flex-wrap justify-end gap-2">
        {!props.missing ? (
          <Button
            label={useRecovery ? gt`Use password only` : gt`Use recovery key`}
            tone="text"
            size="compact"
            disabled={busy}
            onPress={() => setUseRecovery(!useRecovery)}
          />
        ) : null}
        <Button
          label={props.missing ? gt`Turn on` : gt`Unlock`}
          tone="primary"
          size="compact"
          loading={busy}
          disabled={busy || !password || (useRecovery && !recoveryKey.trim())}
          onPress={submit}
        />
      </View>
    </View>
  );
}

function statusLabel(gt: Gt, state: string) {
  switch (state) {
    case "syncing":
      return gt`Syncing`;
    case "synced":
      return gt`Up to date`;
    case "offline":
      return gt`Offline`;
    default:
      return gt`Sync failed`;
  }
}

const loadDevices = (set: (devices: ReadonlyArray<PutmanPlusDevice>) => void) =>
  putmanPlus()
    .devices()
    .then(set, () => set([]));

function Devices() {
  const gt = useGT();
  const [devices, setDevices] = useState<ReadonlyArray<PutmanPlusDevice> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the device list lives in the cloud; fetch it when the screen opens.
  useEffect(() => {
    let live = true;
    void loadDevices((list) => {
      if (live) setDevices(list);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!devices || devices.length === 0) return null;
  const mine = phoneDeviceId();
  return (
    <SettingsSection title={gt`Devices`}>
      {devices.map((device) => (
        <SettingsRow
          key={device.id}
          icon="link"
          label={device.name}
          value={
            device.id === mine ? gt`This device` : new Date(device.lastSeenAt).toLocaleDateString()
          }
          disabled={device.id === mine}
          onPress={() =>
            Dialog.confirm({
              title: gt`Forget ${{ name: device.name }}?`,
              message: gt`This removes it from the list. To sign it out, use Sign out everywhere.`,
              confirmText: gt({ context: "verb, removes an item from a list" })`Forget`,
              destructive: true,
              onConfirm: () =>
                void putmanPlus()
                  .forgetDevice(device.id)
                  .then(() => loadDevices(setDevices))
                  .catch(() => undefined),
            })
          }
        />
      ))}
    </SettingsSection>
  );
}

/** Servers your computer signs this phone in to through PutmanPlus. */
function Servers() {
  const gt = useGT();
  const login = useServerLoginStatus();
  const approval = useServerLoginApproval();
  const connected = useAtomValue(environmentCatalog.catalogValueAtom).entries.size;
  const note =
    login.state === "connecting"
      ? gt`Signing in to ${{ server: login.server }}…`
      : login.state === "failed"
        ? login.tailnet
          ? gt`Couldn't reach ${{ server: login.server }}. It's on your Tailscale network, so turn on Tailscale on this phone, then tap Connect my servers.`
          : gt`Couldn't reach ${{ server: login.server }}. Check that this phone can reach it, then tap Connect my servers.`
        : approval.state === "waiting"
          ? gt`Waiting for approval on your computer (${{ computers: approval.computers.join(", ") }}). Choose Allow in Stoke there.`
          : approval.state === "denied"
            ? gt`Denied on ${{ computer: approval.computer }}. If that was a mistake, tap Ask again.`
            : gt`Your computer signs this phone in to your servers while Stoke is open on it, once you allow this phone there.`;
  return (
    <View className="gap-2">
      <SettingsSection title={gt`Servers`}>
        <SettingsRow icon="server.rack" label={gt`Connected servers`} value={String(connected)} />
        <SettingsRow
          icon="arrow.clockwise"
          label={approval.state === "denied" ? gt`Ask again` : gt`Connect my servers`}
          disabled={login.state === "connecting"}
          onPress={connectMyServers}
        />
      </SettingsSection>
      <Text
        className={
          login.state === "failed" || approval.state === "denied"
            ? "px-2 text-sm leading-normal text-danger-foreground"
            : "px-2 text-sm leading-normal text-foreground-muted"
        }
      >
        {note}
      </Text>
    </View>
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- whether 2-step sign-in is on lives in Cognito; read it when the screen opens.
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
  return (
    <View className="gap-2">
      <SettingsSection title={gt`Two-step sign-in`}>
        <SettingsRow
          icon={TWO_STEP_SYMBOL}
          label={gt`Two-step sign-in`}
          value={enabled === null ? undefined : enabled ? gt`On` : gt`Off`}
          disabled={enabled === null || busy || setup !== null || turningOff}
          onPress={() =>
            enabled
              ? setTurningOff(true)
              : run(async () => setSetup(await putmanPlus().twoStep.begin()))
          }
        />
      </SettingsSection>
      {setup ? (
        <View className="gap-3 rounded-2xl border border-border-subtle p-4">
          <Text className="text-sm text-foreground">
            {gt`Add Stoke to your authenticator app: open the link below on this phone, or scan the code from another device. Then enter the 6-digit code it shows.`}
          </Text>
          <View className="items-center">
            <View className="rounded-lg bg-white p-2">
              <TotpQrCode
                value={setup.uri}
                size={168}
                label={gt`QR code for your authenticator app`}
              />
            </View>
          </View>
          <Text selectable className="font-mono text-sm text-foreground">
            {setup.secret}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {gt`Keep the setup key somewhere safe, like a password manager. If you lose your authenticator, it adds your account to a new one.`}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Open authenticator app`}
              tone="secondary"
              size="compact"
              onPress={() =>
                void Linking.openURL(setup.uri).catch(() =>
                  setError(gt`No authenticator app on this phone opened the link.`),
                )
              }
            />
            <Button
              label={gt`Copy setup key`}
              tone="secondary"
              size="compact"
              onPress={() => void Clipboard.setStringAsync(setup.secret).catch(() => undefined)}
            />
          </View>
          <Field
            label={gt`Authenticator code`}
            kind="code"
            value={code}
            onChangeText={setCode}
            editable={!busy}
          />
          <Message tone="error" text={error} />
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button label={gt`Cancel`} tone="text" size="compact" onPress={close} />
            <Button
              label={gt`Turn on`}
              tone="primary"
              size="compact"
              loading={busy}
              disabled={busy || !code.trim()}
              onPress={() =>
                run(async () => {
                  await putmanPlus().twoStep.finish(code);
                  close();
                  setEnabled(true);
                  setNotice(
                    gt`Two-step sign-in is on. Devices already signed in stay signed in; use Sign out everywhere to sign them out.`,
                  );
                })
              }
            />
          </View>
        </View>
      ) : turningOff ? (
        <View className="gap-3 rounded-2xl border border-border-subtle p-4">
          <Text className="text-sm text-foreground">
            {gt`Enter your password to turn off two-step sign-in.`}
          </Text>
          <Field
            label={gt`Password`}
            kind="password"
            value={password}
            onChangeText={setPassword}
            editable={!busy}
          />
          <Message tone="error" text={error} />
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button label={gt`Cancel`} tone="text" size="compact" onPress={close} />
            <Button
              label={gt`Turn off`}
              tone="danger"
              size="compact"
              loading={busy}
              disabled={busy || !password}
              onPress={() =>
                run(async () => {
                  await putmanPlus().twoStep.turnOff(password);
                  close();
                  setEnabled(false);
                })
              }
            />
          </View>
        </View>
      ) : (
        <>
          <Text className="px-2 text-sm leading-normal text-foreground-muted">
            {enabled
              ? gt`Signing in on a new device takes your password and a code from your authenticator app.`
              : gt`Ask for a code from an authenticator app when you sign in on a new device, so your password alone can't open your account or reach your servers.`}
          </Text>
          <Message tone="notice" text={notice} />
          <Message tone="error" text={error} />
        </>
      )}
    </View>
  );
}

function SignedIn(props: { readonly onRecoveryKey: (recoveryKey: string) => void }) {
  const gt = useGT();
  const navigation = useNavigation();
  const status = usePutmanPlusStatus();
  const chats = useChatBackups();
  const [busy, setBusy] = useState(false);
  if (status.state === "signedOut") return null;
  const act = (action: () => Promise<void>) => {
    setBusy(true);
    action().then(
      () => setBusy(false),
      () => {
        setBusy(false);
        Dialog.alert(gt`Could not reach your Stoke account. Check your connection.`);
      },
    );
  };
  return (
    <View className="gap-6">
      <SettingsSection title={gt`Account`}>
        <SettingsRow
          icon="person.crop.circle"
          label={status.email}
          value={statusLabel(gt, status.state)}
        />
        <SettingsRow
          icon="arrow.clockwise"
          label={gt`Sync now`}
          disabled={status.state === "syncing"}
          onPress={() => void putmanPlus().sync()}
        />
      </SettingsSection>
      <TwoStepSignIn />
      {status.keys === "ready" ? (
        <>
          <Servers />
          <SettingsSection title={gt`Chat backups`}>
            <SettingsRow
              icon="bubble.left.and.bubble.right"
              label={gt`Chat backups`}
              value={String(chats.length)}
              onPress={() => navigation.navigate("SettingsPutmanPlusChats")}
            />
          </SettingsSection>
        </>
      ) : (
        <Unlock missing={status.keys === "missing"} onRecoveryKey={props.onRecoveryKey} />
      )}
      <Devices />
      <SettingsSection>
        <SettingsRow
          icon="xmark"
          label={gt`Sign out`}
          disabled={busy}
          onPress={() => act(() => putmanPlus().signOut())}
        />
        <SettingsRow
          icon="xmark"
          label={gt`Sign out everywhere`}
          disabled={busy}
          onPress={() =>
            Dialog.confirm({
              title: gt`Sign out everywhere?`,
              message: gt`Every device signed in to this account signs out right away.`,
              confirmText: gt`Sign out everywhere`,
              destructive: true,
              onConfirm: () => act(() => putmanPlus().signOutEverywhere()),
            })
          }
        />
        <SettingsRow
          icon="trash"
          label={gt`Delete account`}
          disabled={busy}
          onPress={() =>
            Dialog.confirm({
              title: gt`Delete your Stoke account?`,
              message: gt`This deletes everything your Stoke account stores in the cloud: synced settings, servers, API keys and chat backups. Each device keeps its current settings.`,
              confirmText: gt`Delete account`,
              destructive: true,
              onConfirm: () => act(() => putmanPlus().deleteAccount()),
            })
          }
        />
      </SettingsSection>
    </View>
  );
}

/**
 * Signing in outside Settings. Stays up after the sign-in when there is a recovery key to save,
 * because it is never shown again.
 */
export function AccountSignIn(props: { readonly onDone: () => void }) {
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  return recoveryKey === null ? (
    <SignedOut onRecoveryKey={setRecoveryKey} onSignedIn={props.onDone} />
  ) : (
    <RecoveryKeyNotice recoveryKey={recoveryKey} onDone={props.onDone} />
  );
}

export function PutmanPlusRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const status = usePutmanPlusStatus();
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  return (
    <SettingsScreen title={gt({ context: "product name" })`Stoke account`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {recoveryKey ? (
          <RecoveryKeyNotice recoveryKey={recoveryKey} onDone={() => setRecoveryKey(null)} />
        ) : null}
        {status.state === "signedOut" ? (
          <SignedOut onRecoveryKey={setRecoveryKey} />
        ) : (
          <SignedIn onRecoveryKey={setRecoveryKey} />
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
