import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type ApnsEnvironment,
  PUSH_ANDROID_CHANNEL_ID,
  type RegisterPushDeviceInput,
  WS_METHODS,
  type EnvironmentId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Application from "expo-application";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { msg } from "gt-react-native";
import { AppState, Linking, Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { foregroundPushBehavior } from "./foregroundPushBehavior";
import { consumeLastNotificationResponse } from "./notificationResponseConsumer";
import { routePushResponseOnce, threadDeepLinkOnScreen } from "./pushPayload";
import {
  type EnvironmentPushStatus,
  isUnknownMethodFailure,
  planPushSync,
  type PushPermission,
  type PushSessionMark,
  shouldAskForPushPermission,
} from "./pushRegistrationModel";

/**
 * Phone alerts come straight from the user's own servers: through Firebase on Android and through
 * Apple's push service on iPhone.
 */
export const pushNotificationsSupported = Platform.OS === "android" || Platform.OS === "ios";
const isIos = Platform.OS === "ios";

export interface PushNotificationState {
  /** Null until the system has been asked. */
  readonly permission: PushPermission | null;
  readonly token: string | null;
  /** Why this phone has no push token, such as an app build made without push support. */
  readonly tokenError: string | null;
  readonly environments: ReadonlyMap<EnvironmentId, EnvironmentPushStatus>;
}

const INITIAL_STATE: PushNotificationState = {
  permission: null,
  token: null,
  tokenError: null,
  environments: new Map(),
};

export const pushNotificationStateAtom = Atom.make<PushNotificationState>(INITIAL_STATE).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:push-notifications:state"),
);

/** Connected environments, each with how many sessions it has had, so a reconnect is new. */
const connectedPushSessionsAtom = Atom.make((get) => {
  const sessions = new Map<EnvironmentId, number>();
  for (const environmentId of get(connectedEnvironmentIdsAtom)) {
    const generation = get(environmentCatalog.sessionGenerationAtom(environmentId));
    if (generation > 0) sessions.set(environmentId, generation);
  }
  return sessions;
}).pipe(Atom.withLabel("mobile:push-notifications:sessions"));

const registerCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "push-notifications:register",
  tag: WS_METHODS.serverRegisterPushDevice,
});
const unregisterCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "push-notifications:unregister",
  tag: WS_METHODS.serverUnregisterPushDevice,
});
const sendTestCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "push-notifications:send-test",
  tag: WS_METHODS.serverSendTestPush,
});

// Shorter than a user would wait on the test button; a live connection that never answers
// must not hold up the next registration.
const RPC_TIMEOUT_MS = 20_000;
// Store screenshot builds must not stop on the system notification prompt.
const SHOWCASE_CAPTURE = process.env.EXPO_PUBLIC_SHOWCASE === "1";

type RpcOutcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

function failureText(error: unknown): string {
  if (typeof error === "string") return error;
  return errorDisplayMessage(error, m) ?? (error instanceof Error ? error.message : String(error));
}

/** Every call tolerates an older server that does not know these methods: it never throws. */
async function runPushRpc<A>(
  run: () => Promise<AtomCommandResult<A, unknown>>,
): Promise<RpcOutcome<A>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<RpcOutcome<A>>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, message: m(msg("The server did not answer.")) }),
      RPC_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([
      run().then(
        (result): RpcOutcome<A> =>
          result._tag === "Success"
            ? { ok: true, value: result.value }
            : { ok: false, message: failureText(squashAtomCommandFailure(result)) },
        (error: unknown): RpcOutcome<A> => ({ ok: false, message: failureText(error) }),
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function deviceLabel(): string | undefined {
  return Device.modelName?.trim() || undefined;
}

/**
 * A development-signed iPhone build talks to Apple's sandbox. TestFlight and App Store builds carry
 * no provisioning profile, so an unknown environment is production.
 */
async function apnsEnvironment(): Promise<ApnsEnvironment> {
  try {
    return (await Application.getIosPushNotificationServiceEnvironmentAsync()) ?? "production";
  } catch {
    return "production";
  }
}

/** How the server reaches this phone: the platform, and on iPhone the bundle id and environment. */
async function deviceTarget(): Promise<
  Pick<RegisterPushDeviceInput, "platform" | "appId" | "apnsEnvironment">
> {
  if (!isIos) return { platform: "android" };
  const appId = Application.applicationId?.trim();
  return {
    platform: "ios",
    ...(appId ? { appId } : {}),
    apnsEnvironment: await apnsEnvironment(),
  };
}

function appVersion(): string | undefined {
  const version = Constants.expoConfig?.version?.trim();
  if (!version) return undefined;
  const build = Application.nativeBuildVersion?.trim();
  return build ? `${version} (${build})` : version;
}

function readState(): PushNotificationState {
  return appAtomRegistry.get(pushNotificationStateAtom);
}

function updateState(patch: Partial<PushNotificationState>): void {
  appAtomRegistry.set(pushNotificationStateAtom, { ...readState(), ...patch });
}

function setEnvironmentStatus(environmentId: EnvironmentId, status: EnvironmentPushStatus): void {
  const environments = new Map(readState().environments);
  environments.set(environmentId, status);
  updateState({ environments });
}

interface PushPreferences {
  readonly enabled: boolean;
  readonly alreadyAsked: boolean;
}

function readPushPreferences(): PushPreferences | null {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return null;
  return {
    enabled: preferences.value.pushNotificationsEnabled !== false,
    alreadyAsked: preferences.value.pushPermissionRequested === true,
  };
}

function toPermission(response: Notifications.NotificationPermissionsStatus): PushPermission {
  return {
    status: response.granted
      ? "granted"
      : response.status === Notifications.PermissionStatus.DENIED
        ? "denied"
        : "undetermined",
    canAskAgain: response.canAskAgain,
  };
}

let channelName: string | null = null;
let channelWrite: Promise<void> = Promise.resolve();

/**
 * Creates the channel every alert is posted to, or renames it when the app language changes:
 * Android shows its name in the app's notification settings.
 */
export function nameAgentAlertChannel(name: string): Promise<void> {
  if (Platform.OS !== "android" || name === channelName) return channelWrite;
  channelName = name;
  channelWrite = Notifications.setNotificationChannelAsync(PUSH_ANDROID_CHANNEL_ID, {
    name,
    importance: Notifications.AndroidImportance.HIGH,
  }).then(
    () => undefined,
    (error: unknown) => {
      channelName = null;
      console.warn("[push] could not create the agent alert channel", error);
    },
  );
  return channelWrite;
}

async function refreshPermission(): Promise<PushPermission | null> {
  try {
    const permission = toPermission(await Notifications.getPermissionsAsync());
    updateState({ permission });
    return permission;
  } catch (error) {
    console.warn("[push] could not read the notification permission", error);
    return null;
  }
}

async function requestPermission(): Promise<PushPermission | null> {
  // Android shows no prompt for an app without a notification channel.
  await nameAgentAlertChannel(channelName ?? m(msg("Agent alerts")));
  try {
    const permission = toPermission(await Notifications.requestPermissionsAsync());
    updateState({ permission });
    return permission;
  } catch (error) {
    console.warn("[push] could not ask for the notification permission", error);
    return null;
  }
}

function noTokenText(): string {
  return isIos
    ? m(msg("iOS did not give a notification token."))
    : m(msg("Android did not give a notification token."));
}

/** The token type expo-notifications reports for this platform's push service. */
const nativeTokenType = isIos ? "ios" : "android";

function tokenErrorText(error: unknown): string {
  const text = failureText(error);
  // Without google-services.json (Android) or the push entitlement (iPhone) there is no token.
  return /FirebaseApp|google-services|fcm-credentials|aps-environment/i.test(text)
    ? m(msg("This build of the app was made without notification support."))
    : text;
}

async function refreshToken(): Promise<string | null> {
  try {
    const token = await Notifications.getDevicePushTokenAsync();
    const data = typeof token.data === "string" ? token.data.trim() : "";
    if (token.type !== nativeTokenType || data === "") {
      updateState({ token: null, tokenError: noTokenText() });
      return null;
    }
    updateState({ token: data, tokenError: null });
    return data;
  } catch (error) {
    console.warn("[push] could not get the push token", error);
    updateState({ token: null, tokenError: tokenErrorText(error) });
    return null;
  }
}

/** Opens the system settings page for this app, where notifications can be allowed. */
export function openNotificationSettings(): void {
  void Linking.openSettings().catch((error: unknown) => {
    console.warn("[push] could not open the app's settings", error);
  });
}

let deepLinkOnScreen: string | null = null;

/** Called with the workspace pathname on every root navigation state change. */
export function setPushNotificationPathname(pathname: string): void {
  deepLinkOnScreen = threadDeepLinkOnScreen(pathname);
}

// Registration bookkeeping for this app session.
const registered = new Map<EnvironmentId, PushSessionMark>();
const unregistered = new Map<EnvironmentId, PushSessionMark>();
let installed = false;
let permissionStale = true;
let tokenAttempted = false;
let syncing = false;
let syncAgain = false;

async function registerWith(
  environmentId: EnvironmentId,
  token: string,
  generation: number,
): Promise<void> {
  registered.set(environmentId, { generation, token });
  setEnvironmentStatus(environmentId, { state: "registering" });
  const label = deviceLabel();
  const version = appVersion();
  const target = await deviceTarget();
  const outcome = await runPushRpc(() =>
    runAtomCommand(
      appAtomRegistry,
      registerCommand,
      {
        environmentId,
        input: {
          token,
          ...target,
          ...(label ? { label } : {}),
          ...(version ? { appVersion: version } : {}),
        },
      },
      { reportFailure: false },
    ),
  );
  if (outcome.ok) {
    setEnvironmentStatus(environmentId, {
      state: "registered",
      pushAvailable: outcome.value.pushAvailable,
    });
    return;
  }
  console.warn(`[push] could not register this phone with ${environmentId}: ${outcome.message}`);
  setEnvironmentStatus(
    environmentId,
    isUnknownMethodFailure(outcome.message)
      ? { state: "unsupported" }
      : { state: "failed", message: outcome.message },
  );
}

async function unregisterFrom(
  environmentId: EnvironmentId,
  token: string,
  generation: number,
): Promise<void> {
  unregistered.set(environmentId, { generation, token });
  const outcome = await runPushRpc(() =>
    runAtomCommand(
      appAtomRegistry,
      unregisterCommand,
      { environmentId, input: { token } },
      { reportFailure: false },
    ),
  );
  if (outcome.ok) return;
  if (isUnknownMethodFailure(outcome.message)) {
    // An older server never had this phone, so there is nothing to remove.
    console.info(`[push] ${environmentId} does not support phone notifications`);
    return;
  }
  console.warn(`[push] could not remove this phone from ${environmentId}: ${outcome.message}`);
  setEnvironmentStatus(environmentId, { state: "failed", message: outcome.message });
}

async function syncOnce(): Promise<void> {
  const preferences = readPushPreferences();
  if (preferences === null) return;
  const sessions = appAtomRegistry.get(connectedPushSessionsAtom);

  let permission = readState().permission;
  if (permissionStale || permission === null) {
    permissionStale = false;
    permission = (await refreshPermission()) ?? permission;
  }
  if (
    !SHOWCASE_CAPTURE &&
    shouldAskForPushPermission({
      enabled: preferences.enabled,
      permission,
      alreadyAsked: preferences.alreadyAsked,
      connectedEnvironments: sessions.size,
    })
  ) {
    // Saved before the prompt, so a prompt the app is killed behind is not shown again.
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, { pushPermissionRequested: true });
    permission = (await requestPermission()) ?? permission;
  }

  const needsToken =
    sessions.size > 0 && (!preferences.enabled || permission?.status === "granted");
  let token = readState().token;
  if (token === null && needsToken && !tokenAttempted) {
    tokenAttempted = true;
    token = await refreshToken();
  }

  const plan = planPushSync({
    enabled: preferences.enabled,
    permission,
    token,
    sessions,
    registered,
    unregistered,
  });
  if (token === null) return;
  await Promise.all([
    ...plan.register.map((id) => registerWith(id, token, sessions.get(id)!)),
    ...plan.unregister.map((id) => unregisterFrom(id, token, sessions.get(id)!)),
  ]);
}

/** Runs one sync at a time; a request during a sync runs another after it. */
function requestSync(): void {
  if (!installed) return;
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  void (async () => {
    try {
      do {
        syncAgain = false;
        await syncOnce();
        // The app can uninstall push handling while a sync is running.
        if (!installed) break;
      } while (syncAgain);
    } catch (error) {
      console.warn("[push] notification registration failed", error);
    } finally {
      syncing = false;
    }
  })();
}

/** Turns phone alerts on or off; turning them on asks the system for permission when it can. */
export async function setPushNotificationsEnabled(enabled: boolean): Promise<void> {
  if (!pushNotificationsSupported) return;
  if (enabled) {
    unregistered.clear();
    tokenAttempted = false;
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
      pushNotificationsEnabled: true,
      pushPermissionRequested: true,
    });
    const permission = await refreshPermission();
    if (permission !== null && permission.status !== "granted" && permission.canAskAgain) {
      await requestPermission();
    }
  } else {
    registered.clear();
    tokenAttempted = false;
    updateState({ environments: new Map() });
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
      pushNotificationsEnabled: false,
    });
  }
  requestSync();
}

export type TestPushOutcome =
  | { readonly kind: "sent" }
  | { readonly kind: "not-sent"; readonly message: string };

/** Asks the first connected server to send this phone a test notification. */
export async function sendTestPushNotification(): Promise<TestPushOutcome> {
  const environmentId = appAtomRegistry.get(connectedEnvironmentIdsAtom)[0];
  if (environmentId === undefined) {
    return { kind: "not-sent", message: m(msg("Connect to a server first.")) };
  }
  const token = readState().token ?? (await refreshToken());
  if (token === null) {
    return { kind: "not-sent", message: readState().tokenError ?? noTokenText() };
  }
  const target = await deviceTarget();
  const outcome = await runPushRpc(() =>
    runAtomCommand(
      appAtomRegistry,
      sendTestCommand,
      { environmentId, input: { token, ...target } },
      { reportFailure: false },
    ),
  );
  if (!outcome.ok) {
    console.warn(`[push] the test notification failed on ${environmentId}: ${outcome.message}`);
    return {
      kind: "not-sent",
      message: isUnknownMethodFailure(outcome.message)
        ? m(msg("Your server can't send notifications yet"))
        : outcome.message,
    };
  }
  if (outcome.value.sent) return { kind: "sent" };
  return {
    kind: "not-sent",
    message: outcome.value.reason?.trim() || m(msg("The server did not send it.")),
  };
}

function preferencesKey(): string | null {
  const preferences = readPushPreferences();
  return preferences === null ? null : `${preferences.enabled}:${preferences.alreadyAsked}`;
}

function sessionsKey(): string {
  return JSON.stringify([...appAtomRegistry.get(connectedPushSessionsAtom)]);
}

/**
 * App-lifetime notification wiring: foreground presentation, taps (including the tap that launched
 * the app), and keeping every connected server told about this phone.
 */
export function installPushNotifications(navigate: (deepLink: string) => void): () => void {
  if (!pushNotificationsSupported) return () => {};
  installed = true;
  void nameAgentAlertChannel(m(msg("Agent alerts")));

  Notifications.setNotificationHandler({
    handleNotification: (notification) =>
      Promise.resolve(foregroundPushBehavior(notification, deepLinkOnScreen)),
  });

  const handledResponseIds = new Set<string>();
  const handleResponse = (response: Notifications.NotificationResponse) => {
    routePushResponseOnce({ handledResponseIds, response, navigate });
  };
  const responseSubscription =
    Notifications.addNotificationResponseReceivedListener(handleResponse);
  void consumeLastNotificationResponse({
    getLastResponse: () => Notifications.getLastNotificationResponseAsync(),
    clearLastResponse: () => Notifications.clearLastNotificationResponseAsync(),
    handleResponse,
  });

  const tokenSubscription = Notifications.addPushTokenListener((token) => {
    if (
      token.type !== nativeTokenType ||
      typeof token.data !== "string" ||
      token.data.trim() === ""
    ) {
      return;
    }
    updateState({ token: token.data.trim(), tokenError: null });
    requestSync();
  });

  // Notifications can be allowed in the system settings while the app is away.
  const appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    permissionStale = true;
    tokenAttempted = false;
    requestSync();
  });

  let lastPreferencesKey = preferencesKey();
  const unsubscribePreferences = appAtomRegistry.subscribe(mobilePreferencesAtom, () => {
    // Other preferences change often; only these two matter here.
    const key = preferencesKey();
    if (key === lastPreferencesKey) return;
    lastPreferencesKey = key;
    requestSync();
  });
  let lastSessionsKey = sessionsKey();
  const unsubscribeSessions = appAtomRegistry.subscribe(connectedPushSessionsAtom, () => {
    const key = sessionsKey();
    if (key === lastSessionsKey) return;
    lastSessionsKey = key;
    requestSync();
  });
  requestSync();

  return () => {
    installed = false;
    responseSubscription.remove();
    tokenSubscription.remove();
    appStateSubscription.remove();
    unsubscribePreferences();
    unsubscribeSessions();
    Notifications.setNotificationHandler(null);
  };
}
