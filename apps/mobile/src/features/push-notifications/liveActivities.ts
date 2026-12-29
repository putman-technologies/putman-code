import { environmentPresentationLabel } from "@t3tools/client-runtime/connection";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type LiveActivityRegistration,
  type ProjectId,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import Constants from "expo-constants";
import { msg } from "gt-react-native";
import { AppState, Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { connectedEnvironmentIdsAtom, environmentPresentations } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import {
  appLinkScheme,
  type LiveActivityCard,
  liveActivityLink,
  liveActivityRegistration,
  type LiveActivityReport,
  type LiveActivityReportMark,
  orphanedLiveActivityCards,
  parseLiveActivityLink,
  planLiveActivityReports,
  shouldStartLocalLiveActivity,
} from "./liveActivityModel";
import { nativeLiveActivities } from "./nativeLiveActivities";
import type { NativeLiveActivity, Subscription } from "./nativeLiveActivityTypes";
import { isUnknownMethodFailure } from "./pushRegistrationModel";
import { runPushRpc } from "./pushRpc";

/**
 * iPhone builds with the widget extension, which app.config.ts adds only when Live Activities are
 * built in (off by default since Stoke 2.0 Beta 5, and never in Personal Team builds).
 */
export const liveActivitiesSupported =
  Platform.OS === "ios" &&
  nativeLiveActivities.available &&
  Constants.expoConfig?.extra?.liveActivities === true;

// A card the phone starts expires on its own if its server never takes it over.
const LOCAL_CARD_STALE_AFTER_MS = 10 * 60_000;

const reportCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "push-notifications:report-live-activities",
  tag: WS_METHODS.serverReportLiveActivities,
});

/** A server whose registration said it keeps cards current, with what it knows of this phone. */
interface CardServer {
  readonly generation: number;
  readonly deviceToken: string;
}

let installed = false;
let startToken: string | null = null;
let reregister: () => void = () => {};
const servers = new Map<EnvironmentId, CardServer>();
const reported = new Map<EnvironmentId, LiveActivityReportMark>();
const tokenSubscriptions = new Map<string, Subscription>();
let reconciling = false;
let reconcileAgain = false;

interface LiveActivityPreferences {
  readonly alertsEnabled: boolean;
  readonly liveActivitiesEnabled: boolean;
}

function readPreferences(): LiveActivityPreferences | null {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return null;
  return {
    alertsEnabled: preferences.value.pushNotificationsEnabled !== false,
    liveActivitiesEnabled: preferences.value.liveActivitiesEnabled !== false,
  };
}

/** Cards ride on agent alerts: with alerts off, no server hears about this phone at all. */
function liveActivitiesActive(): boolean {
  const preferences = readPreferences();
  return (
    liveActivitiesSupported &&
    preferences !== null &&
    preferences.alertsEnabled &&
    preferences.liveActivitiesEnabled
  );
}

function linkFor(environmentId: EnvironmentId): string {
  return liveActivityLink(appLinkScheme(Constants.expoConfig?.scheme), environmentId);
}

function serverTitle(environmentId: EnvironmentId): string | null {
  const presentation = appAtomRegistry
    .get(environmentPresentations.presentationsAtom)
    .get(environmentId);
  return presentation ? environmentPresentationLabel(presentation) : null;
}

/** The Live Activity part of this phone's registration with a server, when cards are on. */
export function liveActivityRegistrationFor(
  environmentId: EnvironmentId,
): LiveActivityRegistration | undefined {
  if (!liveActivitiesActive()) return undefined;
  return liveActivityRegistration({
    link: linkFor(environmentId),
    title: serverTitle(environmentId),
    startToken,
  });
}

/** Records what a server answered to this phone's registration in that connection session. */
export function noteLiveActivityRegistration(
  environmentId: EnvironmentId,
  registration: {
    readonly generation: number;
    readonly deviceToken: string;
    readonly keepsCards: boolean;
  },
): void {
  if (!liveActivitiesSupported) return;
  if (registration.keepsCards) {
    servers.set(environmentId, {
      generation: registration.generation,
      deviceToken: registration.deviceToken,
    });
  } else {
    servers.delete(environmentId);
    reported.delete(environmentId);
  }
  requestReconcile();
}

/** The server forgot this phone (alerts were turned off), so it no longer hears about cards. */
export function forgetLiveActivityServer(environmentId: EnvironmentId): void {
  servers.delete(environmentId);
  reported.delete(environmentId);
}

function logFailure(context: string, error: unknown): void {
  console.warn(`[live-activities] ${context}`, error);
}

function endCard(activity: NativeLiveActivity, context: string): void {
  activity.end().catch((error: unknown) => logFailure(context, error));
}

async function readCard(activity: NativeLiveActivity): Promise<LiveActivityCard> {
  const url = activity.readUrl();
  let pushToken: string | null = null;
  try {
    pushToken = (await activity.getPushToken())?.trim() || null;
  } catch (error) {
    logFailure("could not read a card's update token", error);
  }
  return {
    activityId: activity.id,
    linkKnown: url !== undefined,
    environmentId: url === undefined ? null : parseLiveActivityLink(url),
    pushToken,
  };
}

/** iOS hands a card's update token over after it starts, and can replace it later. */
function watchTokens(activities: ReadonlyArray<NativeLiveActivity>): void {
  const ids = new Set(activities.map((activity) => activity.id));
  for (const [id, subscription] of tokenSubscriptions) {
    if (ids.has(id)) continue;
    subscription.remove();
    tokenSubscriptions.delete(id);
  }
  for (const activity of activities) {
    if (tokenSubscriptions.has(activity.id)) continue;
    tokenSubscriptions.set(activity.id, activity.onPushToken(requestReconcile));
  }
}

/** Servers registered in the session they are connected in now. */
function currentServers(): ReadonlyMap<EnvironmentId, CardServer> {
  const connected = new Set(appAtomRegistry.get(connectedEnvironmentIdsAtom));
  const current = new Map<EnvironmentId, CardServer>();
  for (const [environmentId, server] of servers) {
    if (!connected.has(environmentId)) continue;
    const generation = appAtomRegistry.get(environmentCatalog.sessionGenerationAtom(environmentId));
    if (generation === server.generation) current.set(environmentId, server);
  }
  return current;
}

async function sendReport(report: LiveActivityReport<EnvironmentId>): Promise<void> {
  const server = servers.get(report.environmentId);
  if (!server) return;
  const outcome = await runPushRpc(() =>
    runAtomCommand(
      appAtomRegistry,
      reportCommand,
      {
        environmentId: report.environmentId,
        input: { deviceToken: server.deviceToken, activities: report.activities },
      },
      { reportFailure: false },
    ),
  );
  if (outcome.ok) {
    reported.set(report.environmentId, { generation: report.generation, key: report.key });
    if (!outcome.value.liveActivities) {
      console.info(`[live-activities] ${report.environmentId} cannot update this phone's cards`);
    }
    return;
  }
  if (isUnknownMethodFailure(outcome.message)) {
    forgetLiveActivityServer(report.environmentId);
    return;
  }
  console.warn(
    `[live-activities] could not report cards to ${report.environmentId}: ${outcome.message}`,
  );
}

async function reconcileOnce(): Promise<void> {
  try {
    nativeLiveActivities.dismissEnded();
  } catch (error) {
    logFailure("could not clear ended cards", error);
  }
  const activities = nativeLiveActivities.list();
  const preferences = readPreferences();
  if (preferences === null) return;
  if (!liveActivitiesActive()) {
    servers.clear();
    reported.clear();
    watchTokens([]);
    for (const activity of activities) endCard(activity, "could not end a card");
    return;
  }

  watchTokens(activities);
  const read = await Promise.all(activities.map(readCard));
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  const orphans = catalog.isReady
    ? new Set(
        orphanedLiveActivityCards({
          cards: read,
          savedEnvironmentIds: new Set(catalog.entries.keys()),
        }).map((card) => card.activityId),
      )
    : new Set<string>();
  for (const activity of activities) {
    if (orphans.has(activity.id)) endCard(activity, "could not end a card no server owns");
  }

  const cards = read.filter((card) => !orphans.has(card.activityId));
  const reports = planLiveActivityReports({ servers: currentServers(), cards, reported });
  await Promise.all(reports.map(sendReport));
}

/**
 * Reads the cards on the phone, ends those no saved server owns, and tells each server that keeps
 * cards which ones are its own. One run at a time; a request during a run runs another after it.
 */
function requestReconcile(): void {
  if (!installed) return;
  if (reconciling) {
    reconcileAgain = true;
    return;
  }
  reconciling = true;
  void (async () => {
    try {
      do {
        reconcileAgain = false;
        await reconcileOnce();
        if (!installed) break;
      } while (reconcileAgain);
    } catch (error) {
      logFailure("could not update Live Activities", error);
    } finally {
      reconciling = false;
    }
  })();
}

/**
 * Turns the phone's Live Activities on or off. Off ends its cards; either way every connected server
 * hears again, with or without the card details in the registration.
 */
export async function setLiveActivitiesEnabled(enabled: boolean): Promise<void> {
  if (!liveActivitiesSupported) return;
  await runAtomCommand(appAtomRegistry, saveMobilePreferences, {
    liveActivitiesEnabled: enabled,
  });
  requestReconcile();
  reregister();
}

/**
 * After the person sends a message, starts a card for that server when the server keeps cards but
 * cannot start one itself, because this phone has no push-to-start token.
 */
export function startLocalLiveActivity(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly projectId: ProjectId;
}): void {
  if (!installed || !liveActivitiesSupported) return;
  try {
    const activities = nativeLiveActivities.list();
    if (
      !shouldStartLocalLiveActivity({
        active: liveActivitiesActive(),
        startToken,
        serverKeepsCards: currentServers().has(input.environmentId),
        cardEnvironmentIds: activities.map((activity) => parseLiveActivityLink(activity.readUrl())),
        environmentId: input.environmentId,
      })
    ) {
      return;
    }
    const project = appAtomRegistry.get(
      environmentProjects.projectAtom({
        environmentId: input.environmentId,
        projectId: input.projectId,
      }),
    );
    const now = new Date().toISOString();
    nativeLiveActivities.start(
      {
        title: serverTitle(input.environmentId) ?? "Stoke",
        subtitle: m(msg("Agent work in progress")),
        activeCount: 1,
        updatedAt: now,
        activities: [
          {
            environmentId: input.environmentId,
            threadId: input.threadId,
            projectTitle: project?.title ?? "Stoke",
            threadTitle: input.threadTitle,
            modelTitle: "",
            phase: "starting",
            status: m(msg({ context: "agent status" })`Connecting`),
            updatedAt: now,
            deepLink: `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`,
          },
        ],
      },
      linkFor(input.environmentId),
      new Date(Date.now() + LOCAL_CARD_STALE_AFTER_MS),
    );
  } catch (error) {
    // iOS refuses when Live Activities are off for the app in Settings.
    logFailure("could not start a card", error);
    return;
  }
  requestReconcile();
}

function preferencesKey(): string {
  const preferences = readPreferences();
  return preferences === null
    ? ""
    : `${preferences.alertsEnabled}:${preferences.liveActivitiesEnabled}`;
}

function savedServersKey(): string {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  return catalog.isReady ? [...catalog.entries.keys()].sort().join("\n") : "";
}

/**
 * App-lifetime card wiring. `reregisterPushDevice` sends every connected server this phone's
 * registration again, which carries the push-to-start token and the cards switch.
 */
export function installLiveActivities(reregisterPushDevice: () => void): () => void {
  if (!liveActivitiesSupported) return () => {};
  installed = true;
  reregister = reregisterPushDevice;

  const startTokenSubscription = nativeLiveActivities.onPushToStartToken((token) => {
    if (token === startToken) return;
    startToken = token;
    reregister();
    requestReconcile();
  });
  const startSubscription = nativeLiveActivities.onStart(requestReconcile);
  const appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state === "active") requestReconcile();
  });
  let lastPreferencesKey = preferencesKey();
  const unsubscribePreferences = appAtomRegistry.subscribe(mobilePreferencesAtom, () => {
    const key = preferencesKey();
    if (key === lastPreferencesKey) return;
    lastPreferencesKey = key;
    requestReconcile();
  });
  // Saved servers load after launch, and a removed server's card is ended.
  let lastServersKey = savedServersKey();
  const unsubscribeCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, () => {
    const key = savedServersKey();
    if (key === lastServersKey) return;
    lastServersKey = key;
    requestReconcile();
  });
  requestReconcile();

  return () => {
    installed = false;
    reregister = () => {};
    startTokenSubscription.remove();
    startSubscription.remove();
    appStateSubscription.remove();
    unsubscribePreferences();
    unsubscribeCatalog();
    watchTokens([]);
    servers.clear();
    reported.clear();
  };
}
