import { PutmanPlusServer, type PutmanPlusDeviceRegistration } from "@t3tools/contracts";
import {
  openChatBackup,
  type ChatBackup,
  type ChatBackupSummary,
} from "@t3tools/shared/putmanPlusChats";
import {
  boxPublicKey,
  createBoxKeyPair,
  decryptValue,
  encryptValue,
} from "@t3tools/shared/putmanPlusCrypto";
import { ownsServerLoginItem } from "@t3tools/shared/putmanPlusServerLogins";
import {
  createPutmanPlusClient,
  putmanPlusServerId,
  type PutmanPlusAdapter,
  type PutmanPlusSession,
  type PutmanPlusStatus,
  type PutmanPlusSyncState,
} from "@t3tools/shared/putmanPlusSync";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import * as Device from "expo-device";
import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { environmentCatalog } from "../../connection/catalog";
import { SUPPORTED_LOCALES } from "../../i18n/locales";
import { subscribeAppActive } from "../../lib/appState";
import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import {
  ownsPhoneSetting,
  ownsPhoneTheme,
  phoneSettingsPatch,
  phoneThemePatch,
  readPhoneSettings,
  readPhoneTheme,
} from "./phoneSync";

const sessionKey = "putmancode.putmanplus.session";
const deviceIdKey = "putmancode.putmanplus.device-id";
const boxKeyKey = "putmancode.putmanplus.box-key";
// Kept out of device backups; readable after the first unlock so foreground syncs never stall.
const keychain = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const stateFile = "putmanplus-sync-state.json";
const serversFile = "putmanplus-servers.json";
const chatsFile = "putmanplus-chats.json";
const serverLoginsFile = "putmanplus-server-logins.json";

const fileListeners = new Map<string, Set<() => void>>();
const fileVersions = new Map<string, number>();
const fileVersion = (name: string) => fileVersions.get(name) ?? 0;
function subscribeFile(name: string, listener: () => void) {
  const listeners = fileListeners.get(name) ?? new Set();
  fileListeners.set(name, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The engine reads these synchronously; secrets inside are sealed with this device's key. */
function readJson(name: string): unknown {
  try {
    const file = new File(Paths.document, name);
    return file.exists ? JSON.parse(file.textSync()) : null;
  } catch {
    return null;
  }
}

function writeJson(name: string, value: unknown) {
  const file = new File(Paths.document, name);
  if (value === null) {
    if (file.exists) file.delete();
  } else file.writeSync(JSON.stringify(value));
  fileVersions.set(name, fileVersion(name) + 1);
  for (const listener of fileListeners.get(name) ?? []) listener();
}

const SyncState = Schema.Struct({
  cursor: Schema.Number,
  initialized: Schema.Boolean,
  known: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  pending: Schema.Record(
    Schema.String,
    Schema.Struct({ value: Schema.NullOr(Schema.String), changedAt: Schema.Number }),
  ),
});
const isSyncState = Schema.is(SyncState);
const Session = Schema.Struct({
  email: Schema.String,
  refreshToken: Schema.String,
  accountKey: Schema.optional(Schema.String),
  deviceKey: Schema.optional(Schema.String),
});
const decodeSession = Schema.decodeUnknownSync(Schema.fromJsonString(Session));
const isServer = Schema.is(PutmanPlusServer);
const SavedServers = Schema.Record(Schema.String, PutmanPlusServer);
const isSavedServers = Schema.is(SavedServers);
const Sealed = Schema.Record(Schema.String, Schema.String);
const isSealed = Schema.is(Sealed);

const storage = {
  async readSession(): Promise<PutmanPlusSession | null> {
    await whenProtectedDataAvailable();
    try {
      const raw = await SecureStore.getItemAsync(sessionKey, keychain);
      return raw ? decodeSession(raw) : null;
    } catch {
      return null;
    }
  },
  writeSession: (session: PutmanPlusSession) =>
    SecureStore.setItemAsync(sessionKey, JSON.stringify(session), keychain),
  clearSession: () => SecureStore.deleteItemAsync(sessionKey, keychain),
  readState(): PutmanPlusSyncState | null {
    const state = readJson(stateFile);
    return isSyncState(state) ? state : null;
  },
  writeState: (state: PutmanPlusSyncState | null) => writeJson(stateFile, state),
};

let cachedDeviceId: string | null = null;

/** This phone's id in the account's device list. */
export function phoneDeviceId() {
  if (cachedDeviceId) return cachedDeviceId;
  cachedDeviceId = SecureStore.getItem(deviceIdKey, keychain);
  if (!cachedDeviceId) {
    cachedDeviceId = uuidv4();
    SecureStore.setItem(deviceIdKey, cachedDeviceId, keychain);
  }
  return cachedDeviceId;
}

let cachedBoxKey: { readonly secretKey: string; readonly publicKey: string } | null = null;

/**
 * This phone's own key pair. Computers seal server links to the public key and remember an
 * allowed phone by it; the secret key never leaves this phone's keychain, so someone with only
 * the account password can neither read the links nor pass for this phone.
 */
export function phoneBoxKey() {
  if (cachedBoxKey) return cachedBoxKey;
  const saved = SecureStore.getItem(boxKeyKey, keychain);
  if (saved) {
    try {
      cachedBoxKey = { secretKey: saved, publicKey: boxPublicKey(saved) };
      return cachedBoxKey;
    } catch {
      // Unreadable; replace it below. Computers then ask once more about this phone.
    }
  }
  const created = createBoxKeyPair();
  SecureStore.setItem(boxKeyKey, created.secretKey, keychain);
  cachedBoxKey = created;
  return created;
}

export function describeDevice(): PutmanPlusDeviceRegistration {
  const kind =
    Device.deviceType === Device.DeviceType.TABLET
      ? Platform.OS === "ios"
        ? "iPad"
        : "Tablet"
      : Platform.OS === "ios"
        ? "iPhone"
        : "Phone";
  const model = Device.modelName?.trim();
  const name = model && !model.startsWith(kind) ? `${kind} · ${model}` : (model ?? kind);
  return { name: name.slice(0, 80), platform: Platform.OS === "ios" ? "ios" : "android" };
}

function preferences() {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function updatePreferences(patch: object) {
  if (Object.keys(patch).length > 0)
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, patch);
}

const subscribePreferences = (listener: () => void) =>
  appAtomRegistry.subscribe(mobilePreferencesAtom, listener);

const settingsAdapter: PutmanPlusAdapter = {
  collection: "setting",
  owns: ownsPhoneSetting,
  read: () => readPhoneSettings(preferences() ?? {}),
  apply: (changes) => updatePreferences(phoneSettingsPatch(changes, SUPPORTED_LOCALES)),
  subscribe: subscribePreferences,
};

const themeAdapter: PutmanPlusAdapter = {
  collection: "theme",
  owns: ownsPhoneTheme,
  read: () => readPhoneTheme(preferences() ?? {}),
  apply: (changes) => updatePreferences(phoneThemePatch(changes)),
  subscribe: subscribePreferences,
};

function readSavedServers() {
  const saved = readJson(serversFile);
  return isSavedServers(saved) ? saved : {};
}

/** Servers this phone pairs with: always HTTPS, since SSH needs the desktop app. */
function catalogServers() {
  const servers = new Map<string, PutmanPlusServer>();
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  for (const entry of catalog.entries.values()) {
    for (const route of [entry, ...(entry.alternateRoutes ?? [])]) {
      if (Option.isNone(route.profile) || route.profile.value._tag !== "BearerConnectionProfile")
        continue;
      const server: unknown = { kind: "https", url: route.profile.value.httpBaseUrl };
      if (isServer(server)) servers.set(putmanPlusServerId(server), server);
    }
  }
  return servers;
}

const serversAdapter: PutmanPlusAdapter = {
  collection: "environment",
  read() {
    const servers = new Map(Object.entries(readSavedServers()));
    for (const [id, server] of catalogServers()) servers.set(id, server);
    return new Map([...servers].map(([id, server]) => [id, JSON.stringify(server)]));
  },
  apply(changes) {
    const next: Record<string, PutmanPlusServer> = { ...readSavedServers() };
    for (const { id, value } of changes) {
      const server: unknown = value === null ? null : JSON.parse(value);
      if (isServer(server) && putmanPlusServerId(server) === id) next[id] = server;
      else delete next[id];
    }
    writeJson(serversFile, next);
  },
  subscribe(listener) {
    const offCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, listener);
    const offSaved = subscribeFile(serversFile, listener);
    return () => {
      offCatalog();
      offSaved();
    };
  },
};

/** HTTPS servers saved on your other devices that this phone hasn't paired with yet. */
export function putmanPlusServerSuggestions() {
  const mine = catalogServers();
  return Object.entries(readSavedServers()).flatMap(([id, server]) =>
    server.kind === "https" && !mine.has(id) ? [server.url] : [],
  );
}

/** Re-renders when synced servers change; pair the hook with the catalog atom for local ones. */
export const useServerSuggestions = () => {
  useSyncExternalStore(
    (listener) => subscribeFile(serversFile, listener),
    () => fileVersion(serversFile),
  );
  return putmanPlusServerSuggestions();
};

const localChatKey = (id: string) => `local#chat#${id}`;

function readSealedChats() {
  const sealed = readJson(chatsFile);
  return isSealed(sealed) ? sealed : {};
}

/** Summaries of every device's chat backups, sealed with this phone's key on disk. */
const chatsAdapter: PutmanPlusAdapter = {
  collection: "chat",
  encrypted: true,
  read() {
    const key = putmanPlus().deviceKey();
    const chats = new Map<string, string>();
    if (!key) return chats;
    for (const [id, sealed] of Object.entries(readSealedChats())) {
      try {
        chats.set(id, decryptValue(key, localChatKey(id), sealed));
      } catch {
        // Sealed for an earlier session on this phone; the cloud copy replaces it.
      }
    }
    return chats;
  },
  apply(changes) {
    const key = putmanPlus().deviceKey();
    if (!key) return;
    const next = { ...readSealedChats() };
    for (const { id, value } of changes) {
      if (value === null) delete next[id];
      else next[id] = encryptValue(key, localChatKey(id), value);
    }
    writeJson(chatsFile, next);
  },
  subscribe: (listener) => subscribeFile(chatsFile, listener),
};

const localSecretKey = (id: string) => `local#secret#${id}`;

/** This phone's server sign-in request and the links answering it, sealed with its key on disk. */
export function readServerLoginItems(): Map<string, string> {
  const key = putmanPlus().deviceKey();
  const items = new Map<string, string>();
  const sealed = readJson(serverLoginsFile);
  if (!key || !isSealed(sealed)) return items;
  for (const [id, value] of Object.entries(sealed)) {
    try {
      items.set(id, decryptValue(key, localSecretKey(id), value));
    } catch {
      // Sealed for an earlier session on this phone; the cloud copy replaces it.
    }
  }
  return items;
}

export function writeServerLoginItems(
  changes: ReadonlyArray<{ id: string; value: string | null }>,
) {
  const key = putmanPlus().deviceKey();
  if (!key || changes.length === 0) return;
  const sealed = readJson(serverLoginsFile);
  const next: Record<string, string> = isSealed(sealed) ? { ...sealed } : {};
  for (const { id, value } of changes) {
    if (value === null) delete next[id];
    else next[id] = encryptValue(key, localSecretKey(id), value);
  }
  writeJson(serverLoginsFile, next);
}

export const subscribeServerLoginItems = (listener: () => void) =>
  subscribeFile(serverLoginsFile, listener);

/** Only this phone's own request and links; API keys stay with the computers that use them. */
const serverLoginsAdapter: PutmanPlusAdapter = {
  collection: "secret",
  encrypted: true,
  owns: (id) => ownsServerLoginItem(phoneDeviceId())(id),
  read: readServerLoginItems,
  apply: writeServerLoginItems,
  subscribe: subscribeServerLoginItems,
};

export type ChatBackupListItem = ChatBackupSummary & { readonly id: string };

let chatsCache: {
  readonly version: number;
  readonly status: PutmanPlusStatus;
  readonly list: ReadonlyArray<ChatBackupListItem>;
} | null = null;

// Decrypting needs the session's device key, so a new status can reveal the same file.
function chatBackupList() {
  const version = fileVersion(chatsFile);
  const status = putmanPlus().getStatus();
  if (chatsCache?.version === version && chatsCache.status === status) return chatsCache.list;
  const list = [...chatsAdapter.read()].map(([id, json]) => ({
    id,
    ...(JSON.parse(json) as ChatBackupSummary),
  }));
  list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  chatsCache = { version, status, list };
  return list;
}

/** Every backed-up chat across your devices, newest first. */
export const useChatBackups = () =>
  useSyncExternalStore((listener) => {
    const offFile = subscribeFile(chatsFile, listener);
    const offStatus = putmanPlus().subscribe(listener);
    return () => {
      offFile();
      offStatus();
    };
  }, chatBackupList);

/** Downloads and decrypts one backup; needs this phone unlocked. */
export async function loadChatBackup(id: string, blobId: string): Promise<ChatBackup> {
  const plus = putmanPlus();
  const accountKey = plus.accountKey();
  if (!accountKey) throw new Error("locked");
  return openChatBackup(accountKey, id, await plus.getChatBlob(blobId));
}

export async function deleteChatBackup(id: string, blobId: string) {
  await putmanPlus().deleteChatBlob(blobId);
  chatsAdapter.apply([{ id, value: null }]);
}

const keyProgressListeners = new Set<() => void>();
let keyProgress: number | null = null;
const setKeyProgress = (fraction: number | null) => {
  keyProgress = fraction;
  for (const listener of keyProgressListeners) listener();
};

/** How far the password key derivation has got, or null when none is running. */
export const useKeyProgress = () =>
  useSyncExternalStore(
    (listener) => {
      keyProgressListeners.add(listener);
      return () => {
        keyProgressListeners.delete(listener);
      };
    },
    () => keyProgress,
  );

/** Runs a password operation with progress shown, since phones derive the key slowly. */
export async function withKeyProgress<A>(run: () => Promise<A>): Promise<A> {
  setKeyProgress(0);
  try {
    return await run();
  } finally {
    setKeyProgress(null);
  }
}

let client: ReturnType<typeof createPutmanPlusClient> | null = null;

export function putmanPlus() {
  client ??= createPutmanPlusClient({
    deviceId: phoneDeviceId(),
    device: describeDevice(),
    storage,
    adapters: [settingsAdapter, themeAdapter, serversAdapter, chatsAdapter, serverLoginsAdapter],
    onKeyProgress: (fraction) => {
      // Progress fires per block; a whole-percent step is all the bar can show.
      if (keyProgress !== null && Math.floor(fraction * 100) !== Math.floor(keyProgress * 100))
        setKeyProgress(fraction);
    },
  });
  return client;
}

export function usePutmanPlusStatus(): PutmanPlusStatus {
  const plus = putmanPlus();
  return useSyncExternalStore(plus.subscribe, plus.getStatus);
}

/**
 * Resumes a saved session once preferences load, so unset preferences never read as
 * deletions, and syncs each time the app returns to the foreground.
 */
export function installPutmanPlus() {
  let disposed = false;
  const cleanups: Array<() => void> = [];
  void whenProtectedDataAvailable().then(() => {
    if (disposed) return;
    let started = false;
    const offPreferences = appAtomRegistry.subscribe(
      mobilePreferencesAtom,
      (result) => {
        if (started || !AsyncResult.isSuccess(result)) return;
        started = true;
        const plus = putmanPlus();
        // Synced copies belong to the account; the next one on this phone must not upload them.
        cleanups.push(
          plus.subscribe((status) => {
            if (status.state !== "signedOut") return;
            writeJson(serversFile, null);
            writeJson(chatsFile, null);
            writeJson(serverLoginsFile, null);
          }),
        );
        void plus.restore().catch(() => undefined);
      },
      { immediate: true },
    );
    cleanups.push(offPreferences);
    cleanups.push(
      subscribeAppActive(() => {
        if (started) void putmanPlus().sync();
      }),
    );
  });
  return () => {
    disposed = true;
    for (const cleanup of cleanups) cleanup();
  };
}
