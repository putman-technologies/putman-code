// @effect-diagnostics globalDate:off globalTimers:off extendsNativeError:off - A long-lived promise client shared by web and mobile, outside an Effect runtime.
import type {
  PutmanPlusChange,
  PutmanPlusCloudConfig,
  PutmanPlusCollection,
  PutmanPlusDevice,
  PutmanPlusDeviceRegistration,
  PutmanPlusItem,
  PutmanPlusKeysResponse,
  PutmanPlusKeyEnvelope,
  PutmanPlusPullResponse,
  PutmanPlusPushResponse,
} from "@t3tools/contracts";
import { cloneUrlRepositoryPath } from "./cloneUrl.ts";
import {
  createPutmanPlusAuth,
  PutmanPlusAuthError,
  type PutmanPlusTokens,
} from "./putmanPlusAuth.ts";

const MAX_PUSH = 50;

const putmanPlusCloud: PutmanPlusCloudConfig = {
  region: "us-east-1",
  userPoolId: "us-east-1_4WgrJIn1j",
  clientId: "49nb6q18jtnmftcam728fvr6r2",
  apiUrl: "https://k7rss6kzysvitx3w4uohxacgmy0obfmi.lambda-url.us-east-1.on.aws",
  socketUrl: "wss://dtwf9qwd0d.execute-api.us-east-1.amazonaws.com/v1",
};

/** One synced collection on this device. Values are JSON text; absent means deleted. */
export interface PutmanPlusAdapter {
  readonly collection: PutmanPlusCollection;
  read(): ReadonlyMap<string, string>;
  apply(changes: ReadonlyArray<{ id: string; value: string | null }>): Promise<void> | void;
  subscribe(listener: () => void): () => void;
}

/**
 * `known` is the last value this device and the cloud agreed on; `pending` holds local edits with
 * the time they were made, so an edit made offline still loses to a newer edit from elsewhere.
 */
export interface PutmanPlusSyncState {
  readonly cursor: number;
  readonly initialized: boolean;
  readonly known: Readonly<Record<string, string | null>>;
  readonly pending: Readonly<Record<string, { value: string | null; changedAt: number }>>;
}

export const emptySyncState: PutmanPlusSyncState = {
  cursor: 0,
  initialized: false,
  known: {},
  pending: {},
};

export const syncKey = (collection: string, id: string) => `${collection}#${id}`;

/** One id per repository, however a device spells its remote: SSH or HTTPS, with or without .git. */
export function syncedProjectId(remoteUrl: string) {
  const path = cloneUrlRepositoryPath(remoteUrl) ?? remoteUrl;
  return path
    .toLowerCase()
    .replace(/[^a-z0-9._:@/+=-]/g, "-")
    .slice(0, 200);
}
const splitKey = (key: string) => {
  const index = key.indexOf("#");
  return { collection: key.slice(0, index) as PutmanPlusCollection, id: key.slice(index + 1) };
};

/** Records local edits that differ from what the cloud last agreed on. */
export function detectLocalChanges(
  state: PutmanPlusSyncState,
  local: ReadonlyMap<string, string>,
  collections: ReadonlySet<string>,
  now: number,
): PutmanPlusSyncState {
  const pending = { ...state.pending };
  const keys = new Set([...local.keys(), ...Object.keys(state.known)]);
  for (const key of keys) {
    if (!collections.has(splitKey(key).collection)) continue;
    const value = local.get(key) ?? null;
    const agreed = key in pending ? pending[key]!.value : (state.known[key] ?? null);
    if (value !== agreed && !(value === null && !(key in state.known)))
      pending[key] = { value, changedAt: now };
  }
  return { ...state, pending };
}

/** Folds pulled items in. Returns the changes this device must apply locally. */
export function mergeRemote(
  state: PutmanPlusSyncState,
  local: ReadonlyMap<string, string>,
  items: readonly PutmanPlusItem[],
  cursor: number,
) {
  const known = { ...state.known };
  const pending = { ...state.pending };
  const apply = new Map<string, string | null>();
  for (const item of items) {
    const key = syncKey(item.collection, item.id);
    const mine = pending[key];
    if (mine && mine.changedAt >= item.changedAt) continue;
    delete pending[key];
    known[key] = item.value;
    if ((local.get(key) ?? null) !== item.value) apply.set(key, item.value);
  }
  return { state: { ...state, known, pending, cursor }, apply };
}

/** Settles a push: accepted edits become known, superseded ones take the cloud's value. */
export function settlePush(
  state: PutmanPlusSyncState,
  sent: ReadonlyArray<{ key: string; value: string | null; changedAt: number }>,
  superseded: readonly PutmanPlusItem[],
) {
  const known = { ...state.known };
  const pending = { ...state.pending };
  const apply = new Map<string, string | null>();
  const lost = new Map(superseded.map((item) => [syncKey(item.collection, item.id), item]));
  for (const change of sent) {
    const cloud = lost.get(change.key);
    known[change.key] = cloud ? cloud.value : change.value;
    if (pending[change.key]?.changedAt === change.changedAt) {
      delete pending[change.key];
      if (cloud) apply.set(change.key, cloud.value);
    }
  }
  return { state: { ...state, known, pending }, apply };
}

export interface PutmanPlusSession {
  readonly email: string;
  readonly refreshToken: string;
}

export interface PutmanPlusStorage {
  readSession(): Promise<PutmanPlusSession | null>;
  writeSession(session: PutmanPlusSession): Promise<void>;
  clearSession(): Promise<void>;
  readState(): PutmanPlusSyncState | null;
  writeState(state: PutmanPlusSyncState | null): void;
}

export type PutmanPlusStatus =
  | { readonly state: "signedOut" }
  | {
      readonly state: "syncing" | "synced" | "offline" | "error";
      readonly email: string;
      readonly lastSyncedAt: number | null;
      readonly error?: string;
    };

interface ClientOptions {
  readonly deviceId: string;
  readonly device: PutmanPlusDeviceRegistration;
  readonly storage: PutmanPlusStorage;
  readonly adapters: readonly PutmanPlusAdapter[];
  readonly cloud?: PutmanPlusCloudConfig;
  readonly fetch?: typeof fetch;
  readonly WebSocket?: typeof WebSocket;
}

class PutmanPlusApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createPutmanPlusClient(options: ClientOptions) {
  const cloud = options.cloud ?? putmanPlusCloud;
  const http = options.fetch ?? globalThis.fetch.bind(globalThis);
  const Socket = options.WebSocket ?? globalThis.WebSocket;
  const auth = createPutmanPlusAuth({ ...cloud, fetch: http });
  const collections = new Set(options.adapters.map((adapter) => adapter.collection));
  const listeners = new Set<(status: PutmanPlusStatus) => void>();
  let status: PutmanPlusStatus = { state: "signedOut" };
  let session: PutmanPlusSession | null = null;
  let tokens: PutmanPlusTokens | null = null;
  let socket: WebSocket | null = null;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let unsubscribe: Array<() => void> = [];
  let running: Promise<void> | null = null;
  let again = false;
  let lastSyncedAt: number | null = null;
  let generation = 0;

  const setStatus = (next: PutmanPlusStatus) => {
    status = next;
    for (const listener of listeners) listener(next);
  };
  const report = (state: "syncing" | "synced" | "offline" | "error", error?: string) => {
    if (session)
      setStatus({ state, email: session.email, lastSyncedAt, ...(error ? { error } : {}) });
  };

  async function accessToken() {
    if (!session) throw new PutmanPlusApiError(401, "Sign in to PutmanPlus.");
    if (tokens && Date.now() < tokens.expiresAt) return tokens.accessToken;
    tokens = await auth.refresh(session.refreshToken);
    return tokens.accessToken;
  }

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await accessToken();
    let response: Response;
    try {
      response = await http(cloud.apiUrl + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new PutmanPlusApiError(0, "Could not reach PutmanPlus.");
    }
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      if (response.status === 401) tokens = null;
      throw new PutmanPlusApiError(response.status, data.error ?? `HTTP ${response.status}`);
    }
    return data as T;
  }

  const readLocal = () => {
    const local = new Map<string, string>();
    for (const adapter of options.adapters)
      for (const [id, value] of adapter.read()) local.set(syncKey(adapter.collection, id), value);
    return local;
  };

  async function applyLocal(changes: ReadonlyMap<string, string | null>) {
    for (const adapter of options.adapters) {
      const mine = [...changes]
        .map(([key, value]) => ({ ...splitKey(key), value }))
        .filter((change) => change.collection === adapter.collection)
        .map(({ id, value }) => ({ id, value }));
      if (mine.length > 0) await adapter.apply(mine);
    }
  }

  const save = (state: PutmanPlusSyncState, started: number) => {
    if (started !== generation) return false;
    options.storage.writeState(state);
    return true;
  };

  /** Stamps local edits as they happen, so offline edits keep their real time. */
  function recordLocal() {
    const state = options.storage.readState();
    if (!session || !state?.initialized) return state ?? emptySyncState;
    const next = detectLocalChanges(state, readLocal(), collections, Date.now());
    options.storage.writeState(next);
    return next;
  }

  // Each step saves state before touching local data, so the adapters' own change events
  // see the new agreed values and are not mistaken for edits.
  async function syncOnce() {
    const started = generation;
    let state = recordLocal();
    let more = true;
    while (more) {
      const page = await api<PutmanPlusPullResponse>("GET", `/v1/items?since=${state.cursor}`);
      const merged = mergeRemote(state, readLocal(), page.items, page.seq);
      if (!save(merged.state, started)) return;
      await applyLocal(merged.apply);
      state = merged.state;
      more = page.more;
    }
    // A first sync restores the cloud copy, then uploads only what the cloud lacks.
    if (!state.initialized) {
      state = detectLocalChanges(
        { ...state, initialized: true },
        readLocal(),
        collections,
        Date.now(),
      );
      if (!save(state, started)) return;
    }
    const entries = Object.entries(state.pending);
    for (let index = 0; index < entries.length; index += MAX_PUSH) {
      const sent = entries
        .slice(index, index + MAX_PUSH)
        .map(([key, change]) => ({ key, ...change }));
      const changes: PutmanPlusChange[] = sent.map(({ key, value, changedAt }) => ({
        ...splitKey(key),
        value,
        changedAt,
      }));
      const result = await api<PutmanPlusPushResponse>("POST", "/v1/items", {
        deviceId: options.deviceId,
        changes,
      });
      const settled = settlePush(options.storage.readState() ?? state, sent, result.superseded);
      if (!save(settled.state, started)) return;
      await applyLocal(settled.apply);
      state = settled.state;
    }
  }

  function sync(): Promise<void> {
    if (!session) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    report("syncing");
    running = (async () => {
      try {
        do {
          again = false;
          await syncOnce();
        } while (again);
        lastSyncedAt = Date.now();
        report("synced");
      } catch (error) {
        if (error instanceof PutmanPlusAuthError && error.code === "NotAuthorized") {
          await signOutLocally();
          return;
        }
        const offline =
          (error instanceof PutmanPlusApiError && error.status === 0) ||
          (error instanceof PutmanPlusAuthError && error.code === "Network");
        report(offline ? "offline" : "error", error instanceof Error ? error.message : undefined);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  let debounce: ReturnType<typeof setTimeout> | null = null;
  const scheduleSync = (delay = 600) => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      void sync();
    }, delay);
  };

  function connectSocket(attempt = 0) {
    if (!session || !Socket) return;
    const mine = generation;
    void accessToken()
      .then((token) => {
        if (mine !== generation) return;
        const ws = new Socket(
          `${cloud.socketUrl}?deviceId=${encodeURIComponent(options.deviceId)}&token=${token}`,
        );
        socket = ws;
        let ping: ReturnType<typeof setInterval> | null = null;
        ws.onopen = () => {
          attempt = 0;
          ping = setInterval(() => ws.send('{"action":"ping"}'), 5 * 60 * 1000);
          scheduleSync(0);
        };
        ws.onmessage = () => scheduleSync(200);
        ws.onclose = () => {
          if (ping) clearInterval(ping);
          if (socket === ws) socket = null;
          if (mine !== generation) return;
          const wait = Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6));
          timers.push(setTimeout(() => connectSocket(attempt + 1), wait));
        };
      })
      .catch(() => {
        if (mine === generation) timers.push(setTimeout(() => connectSocket(attempt + 1), 30_000));
      });
  }

  function start() {
    generation++;
    unsubscribe = options.adapters.map((adapter) =>
      adapter.subscribe(() => {
        recordLocal();
        scheduleSync();
      }),
    );
    // The socket is the fast path; this catches anything missed while it reconnects.
    const poll = setInterval(() => void sync(), 5 * 60 * 1000);
    timers.push(poll as unknown as ReturnType<typeof setTimeout>);
    connectSocket();
    void api("PUT", `/v1/devices/${options.deviceId}`, options.device).catch(() => undefined);
    void sync();
  }

  function stop() {
    generation++;
    for (const off of unsubscribe) off();
    unsubscribe = [];
    for (const timer of timers) {
      clearTimeout(timer);
      clearInterval(timer as unknown as ReturnType<typeof setInterval>);
    }
    timers = [];
    if (debounce) clearTimeout(debounce);
    socket?.close();
    socket = null;
  }

  async function signOutLocally() {
    stop();
    session = null;
    tokens = null;
    lastSyncedAt = null;
    await options.storage.clearSession();
    options.storage.writeState(null);
    setStatus({ state: "signedOut" });
  }

  async function begin(email: string, next: PutmanPlusTokens) {
    stop();
    session = { email: email.trim().toLowerCase(), refreshToken: next.refreshToken };
    tokens = next;
    await options.storage.writeSession(session);
    options.storage.writeState(null);
    report("syncing");
    start();
  }

  return {
    auth,
    getStatus: () => status,
    subscribe(listener: (status: PutmanPlusStatus) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Resumes a saved session at app start. */
    async restore() {
      const saved = await options.storage.readSession();
      if (!saved) return setStatus({ state: "signedOut" });
      session = saved;
      report("syncing");
      start();
    },
    async signIn(email: string, password: string) {
      await begin(email, await auth.signIn(email, password));
    },
    sync,
    async signOut() {
      const refresh = session?.refreshToken;
      if (refresh) await auth.revoke(refresh).catch(() => undefined);
      await signOutLocally();
    },
    async signOutEverywhere() {
      await api("POST", "/v1/sign-out-everywhere");
      await signOutLocally();
    },
    async deleteAccount() {
      await api("DELETE", "/v1/account");
      await signOutLocally();
    },
    async changePassword(previous: string, password: string) {
      await auth.changePassword(await accessToken(), previous, password);
    },
    devices: () =>
      api<{ devices: PutmanPlusDevice[] }>("GET", "/v1/devices").then((r) => r.devices),
    forgetDevice: (id: string) => api("DELETE", `/v1/devices/${encodeURIComponent(id)}`),
    keys: () => api<PutmanPlusKeysResponse>("GET", "/v1/keys"),
    saveKeys: (envelope: PutmanPlusKeyEnvelope, revision: number) =>
      api<{ revision: number }>("PUT", "/v1/keys", { envelope, revision }),
  };
}

export type PutmanPlusClient = ReturnType<typeof createPutmanPlusClient>;
