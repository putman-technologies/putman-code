import {
  ClientSettingsPatch,
  PutmanPlusProject,
  PutmanPlusServer,
  type ClientSettings,
  type EnvironmentId,
  type PutmanPlusDeviceRegistration,
} from "@t3tools/contracts";
import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
} from "@t3tools/client-runtime/operations/projects";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  createPutmanPlusClient,
  syncedProjectId,
  type PutmanPlusAdapter,
  type PutmanPlusStatus,
} from "@t3tools/shared/putmanPlusSync";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";
import { m } from "../i18n/messages";
import { newProjectId } from "../lib/utils";
import { readProjects, useProjects } from "../state/entities";
import { readEnvironment } from "../state/environments";
import { environmentProjects } from "../state/projects";
import { sourceControlEnvironment } from "../state/sourceControl";
import { environmentCatalog } from "../connection/catalog";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsUpdate,
  subscribeClientSettings,
} from "../hooks/useSettings";
import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import {
  getThemeSnapshot,
  readThemeHalvesRaw,
  setAppearanceMode,
  setTheme,
  setThemeHalf,
  subscribeThemePreference,
} from "../hooks/useTheme";
import { subscribeAtomChanges } from "../rpc/atomRegistry";
import {
  getCustomThemes,
  installCustomTheme,
  isKnownThemePreference,
  parseThemeFile,
  removeCustomTheme,
  subscribeToCustomThemes,
  updateCustomTheme,
} from "../themePalette";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { putmanPlusDeviceId, putmanPlusStorage } from "./putmanPlusStorage";

/**
 * Settings that describe this machine rather than the person: installed fonts, OS permissions and
 * shortcuts, microphones, per-device browser cookie profiles, and legacy keys now kept on servers.
 */
const DEVICE_ONLY_SETTINGS = new Set<string>([
  "notificationMode",
  "loadBalancingWeights",
  "browserProfiles",
  "browserDefaultProfileId",
  "fontFamilyCode",
  "fontFamilyComposer",
  "fontFamilySans",
  "fontFamilyTerminal",
  "onboardingCompletedAt",
  "favorites",
  "providerModelPreferences",
  "pullRequestMergeMethodOverrides",
  "threadDetailsUsageEnabled",
  "voiceMicrophone",
  "voiceMicrophones",
  "snapShotEnabled",
  "snapShotIncludeAccessibility",
  "snapShotShortcut",
  "snapShotPlaySound",
  "snapShotSound",
  "snapShotFlash",
  "snapShotAnimations",
]);
const syncedSettingKeys = Object.keys(ClientSettingsPatch.fields).filter(
  (key) => !DEVICE_ONLY_SETTINGS.has(key),
);
const decodePatch = Schema.decodeUnknownSync(ClientSettingsPatch);

const settingsAdapter: PutmanPlusAdapter = {
  collection: "setting",
  read() {
    const settings = getClientSettings() as Record<string, unknown>;
    const values = new Map<string, string>();
    for (const key of syncedSettingKeys)
      if (settings[key] !== undefined) values.set(key, JSON.stringify(settings[key]));
    return values;
  },
  async apply(changes) {
    const patch: Record<string, unknown> = {};
    for (const { id, value } of changes)
      if (value !== null && syncedSettingKeys.includes(id)) patch[id] = JSON.parse(value);
    let valid: Partial<ClientSettings>;
    try {
      valid = decodePatch(patch) as Partial<ClientSettings>;
    } catch {
      return;
    }
    if (Object.keys(valid).length > 0)
      await persistClientSettingsUpdate((settings) => ({ ...settings, ...valid }));
  },
  subscribe: subscribeClientSettings,
};

// Theme CSS can reach 100 KB; anything over the item limit stays on the device that made it.
const MAX_THEME_JSON = 60 * 1024;

const themeAdapter: PutmanPlusAdapter = {
  collection: "theme",
  read() {
    const values = new Map<string, string>();
    const snapshot = getThemeSnapshot();
    values.set("theme", JSON.stringify(snapshot.theme));
    values.set("appearance", JSON.stringify(snapshot.appearanceMode));
    values.set("halves", JSON.stringify(readThemeHalvesRaw()));
    for (const theme of getCustomThemes()) {
      const json = JSON.stringify(theme);
      if (json.length <= MAX_THEME_JSON) values.set(`custom:${theme.id}`, json);
    }
    return values;
  },
  apply(changes) {
    // Install custom themes first: an unknown theme id silently falls back to light.
    for (const { id, value } of changes) {
      if (!id.startsWith("custom:")) continue;
      const themeId = id.slice("custom:".length);
      if (value === null) {
        removeCustomTheme(themeId);
        continue;
      }
      try {
        const theme = parseThemeFile(JSON.parse(value));
        if (getCustomThemes().some((existing) => existing.id === theme.id))
          updateCustomTheme(theme);
        else installCustomTheme(theme);
      } catch {
        // A theme this version cannot read stays in the cloud for devices that can.
      }
    }
    for (const { id, value } of changes) {
      if (value === null) continue;
      const parsed: unknown = JSON.parse(value);
      if (id === "theme" && typeof parsed === "string" && isKnownThemePreference(parsed))
        setTheme(parsed as Parameters<typeof setTheme>[0]);
      if (id === "appearance" && (parsed === "system" || parsed === "light" || parsed === "dark"))
        setAppearanceMode(parsed);
      if (id === "halves" && typeof parsed === "object" && parsed !== null) {
        const halves = parsed as { light?: unknown; dark?: unknown };
        for (const half of ["light", "dark"] as const) {
          const themeId = halves[half];
          setThemeHalf(half, typeof themeId === "string" ? themeId : null);
        }
      }
    }
  },
  subscribe(listener) {
    const offTheme = subscribeThemePreference(listener);
    const offCustom = subscribeToCustomThemes(listener);
    return () => {
      offTheme();
      offCustom();
    };
  },
};

const serversKey = "putmancode:putmanplus:servers";
const assistantHostKey = "putmancode:personal-assistant:ssh-host";
const SavedServers = Schema.Record(Schema.String, PutmanPlusServer);
const isServer = Schema.is(PutmanPlusServer);
const readSavedServers = () => readLocalStorageValue(serversKey, {}, SavedServers);

function catalogServers() {
  const servers = new Map<string, PutmanPlusServer>();
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  for (const entry of catalog.entries.values()) {
    for (const route of [entry, ...(entry.alternateRoutes ?? [])]) {
      if (Option.isNone(route.profile)) continue;
      const profile = route.profile.value;
      const server: unknown =
        profile._tag === "SshConnectionProfile"
          ? { kind: "ssh", ...profile.target }
          : profile._tag === "BearerConnectionProfile"
            ? { kind: "https", url: profile.httpBaseUrl }
            : null;
      if (isServer(server)) servers.set(serverId(server), server);
    }
  }
  return servers;
}

function serverId(server: PutmanPlusServer) {
  if (server.kind === "ssh") return `ssh:${server.alias}`;
  if (server.kind === "https")
    return `https:${server.url.slice("https://".length).replace(/\/$/, "")}`;
  return "assistant";
}

/**
 * Servers this device uses plus those synced from elsewhere. Disconnecting a server here does not
 * remove it from the account; forgetting a synced suggestion does.
 */
const serversAdapter: PutmanPlusAdapter = {
  collection: "environment",
  read() {
    const servers = new Map(Object.entries(readSavedServers()));
    for (const [id, server] of catalogServers()) servers.set(id, server);
    const host = readLocalStorageValue(assistantHostKey, "", Schema.String);
    const assistant = { kind: "assistant", host };
    if (host && isServer(assistant)) servers.set("assistant", assistant);
    return new Map([...servers].map(([id, server]) => [id, JSON.stringify(server)]));
  },
  apply(changes) {
    writeLocalStorageValue(
      serversKey,
      (saved) => {
        const next = { ...saved };
        for (const { id, value } of changes) {
          const server: unknown = value === null ? null : JSON.parse(value);
          if (isServer(server) && serverId(server) === id) next[id] = server;
          else delete next[id];
        }
        return next;
      },
      {},
      SavedServers,
    );
  },
  subscribe(listener) {
    const offCatalog = subscribeAtomChanges(environmentCatalog.catalogValueAtom, listener);
    const offSaved = subscribeLocalStorageKey(serversKey, listener);
    const offHost = subscribeLocalStorageKey(assistantHostKey, listener);
    return () => {
      offCatalog();
      offSaved();
      offHost();
    };
  },
};

/** Synced servers this device has not connected to yet, for the Add environment dialog. */
export function putmanPlusServerSuggestions() {
  const mine = catalogServers();
  const saved = Object.entries(readSavedServers()).filter(([id]) => !mine.has(id));
  return {
    https: saved.flatMap(([, server]) => (server.kind === "https" ? [server.url] : [])),
    ssh: saved.flatMap(([, server]) => (server.kind === "ssh" ? [server] : [])),
  };
}

/** The assistant host saved on another device, as an address this device can reach. */
export function suggestedAssistantHost() {
  const saved = readSavedServers();
  const host = saved.assistant?.kind === "assistant" ? saved.assistant.host : "";
  const route = saved[`ssh:${host}`];
  if (route?.kind === "ssh" && (route.port === null || route.port === 22))
    return route.username ? `${route.username}@${route.hostname}` : route.hostname;
  return host;
}

const projectsKey = "putmancode:putmanplus:projects";
const SavedProjects = Schema.Record(Schema.String, PutmanPlusProject);
const isProject = Schema.is(PutmanPlusProject);
const readSavedProjects = () => readLocalStorageValue(projectsKey, {}, SavedProjects);

function connectedProjects() {
  const projects = new Map<string, PutmanPlusProject>();
  for (const project of readProjects()) {
    const remoteUrl =
      project.repositoryIdentity?.origin?.remoteUrl ??
      project.repositoryIdentity?.locator.remoteUrl;
    const record = { title: project.title, remoteUrl };
    if (remoteUrl && isProject(record)) projects.set(syncedProjectId(remoteUrl), record);
  }
  return projects;
}

/** Like servers: removing a project from a host keeps it on the account; Forget removes it. */
const projectsAdapter: PutmanPlusAdapter = {
  collection: "project",
  read() {
    const projects = new Map(Object.entries(readSavedProjects()));
    for (const [id, project] of connectedProjects()) projects.set(id, project);
    return new Map([...projects].map(([id, project]) => [id, JSON.stringify(project)]));
  },
  apply(changes) {
    writeLocalStorageValue(
      projectsKey,
      (saved) => {
        const next = { ...saved };
        for (const { id, value } of changes) {
          const project: unknown = value === null ? null : JSON.parse(value);
          if (isProject(project)) next[id] = project;
          else delete next[id];
        }
        return next;
      },
      {},
      SavedProjects,
    );
  },
  subscribe(listener) {
    const offProjects = subscribeAtomChanges(environmentProjects.projectsAtom, listener);
    const offSaved = subscribeLocalStorageKey(projectsKey, listener);
    return () => {
      offProjects();
      offSaved();
    };
  },
};

/** Synced projects that none of this device's environments have yet. */
export function usePutmanPlusProjectSuggestions() {
  const [saved] = useLocalStorage(projectsKey, {}, SavedProjects);
  const projects = useProjects();
  const here = new Set(
    projects.flatMap((project) => {
      const remoteUrl =
        project.repositoryIdentity?.origin?.remoteUrl ??
        project.repositoryIdentity?.locator.remoteUrl;
      return remoteUrl ? [syncedProjectId(remoteUrl)] : [];
    }),
  );
  return Object.entries(saved)
    .filter(([id]) => !here.has(id))
    .map(([id, project]) => ({ id, ...project }));
}

export function forgetSyncedProject(id: string) {
  writeLocalStorageValue(
    projectsKey,
    (saved) => Object.fromEntries(Object.entries(saved).filter(([key]) => key !== id)),
    {},
    SavedProjects,
  );
}

/** Clones a synced project into the environment's usual project folder. */
export async function cloneSyncedProject(project: PutmanPlusProject, environmentId: EnvironmentId) {
  const settings = readEnvironment(environmentId)?.serverConfig?.settings;
  const destinationPath = getCloneDestinationPath(
    getAddProjectInitialQuery(settings?.addProjectBaseDirectory),
    getCloneDirectoryPath(project.remoteUrl, settings?.ghqCloneLayout === true),
  );
  const started = await runAtomCommand(
    appAtomRegistry,
    sourceControlEnvironment.startProjectClone,
    {
      environmentId,
      input: {
        projectId: newProjectId(),
        title: project.title,
        createdAt: new Date().toISOString(),
        remoteUrl: project.remoteUrl,
        destinationPath,
      },
    },
    { label: "Clone synced project", reportFailure: false },
  );
  if (started._tag === "Failure")
    throw new Error(thrownErrorMessage(squashAtomCommandFailure(started), m) ?? destinationPath);
  return destinationPath;
}

function describeDevice(): PutmanPlusDeviceRegistration {
  const agent = navigator.userAgent;
  const os = /Mac/.test(agent)
    ? "macOS"
    : /Windows/.test(agent)
      ? "Windows"
      : /Android/.test(agent)
        ? "Android"
        : /iPhone|iPad/.test(agent)
          ? "iOS"
          : "Linux";
  const desktop = Boolean(window.desktopBridge);
  return {
    name: `${desktop ? "Desktop" : "Browser"} · ${os}`,
    platform: desktop ? "desktop" : "web",
  };
}

export const putmanPlusDevice = { id: putmanPlusDeviceId(), ...describeDevice() };

export const putmanPlus = createPutmanPlusClient({
  deviceId: putmanPlusDevice.id,
  device: { name: putmanPlusDevice.name, platform: putmanPlusDevice.platform },
  storage: putmanPlusStorage,
  adapters: [settingsAdapter, themeAdapter, serversAdapter, projectsAdapter],
});

export function usePutmanPlusStatus(): PutmanPlusStatus {
  return useSyncExternalStore(putmanPlus.subscribe, putmanPlus.getStatus, putmanPlus.getStatus);
}

let started = false;
/** Resumes a saved session once settings have loaded, and syncs when the app regains focus. */
export function startPutmanPlus() {
  if (started) return;
  started = true;
  // The Microsoft 365 profile cache from the feature PutmanPlus replaced.
  writeLocalStorageValue("putmancode:365:last-profile", null, null, Schema.Null);
  void ensureClientSettingsHydrated()
    .then(() => putmanPlus.restore())
    .catch(() => undefined);
  const wake = () => {
    if (!document.hidden) void putmanPlus.sync();
  };
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", wake);
}
