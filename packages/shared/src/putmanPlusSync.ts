// oxlint-disable effecttsgo/global-date effecttsgo/global-timers effecttsgo/extends-native-error -- A long-lived promise client shared by web and mobile, outside an Effect runtime.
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
  PutmanPlusServer,
  StokePlusPlan,
} from "@t3tools/contracts";
import {
  PUTMAN_PLUS_MAX_PUSH_BYTES,
  PUTMAN_PLUS_MAX_PUSH_CHANGES,
  PUTMAN_PLUS_MAX_PUSH_WIRE_BYTES,
  putmanPlusValueBytes,
  putmanPlusWireBytes,
} from "@t3tools/contracts";
import { cloneUrlRepositoryPath } from "./cloneUrl.ts";
import {
  createPutmanPlusAuth,
  PutmanPlusAuthError,
  totpSetupUri,
  type PutmanPlusSignInStep,
  type PutmanPlusTokens,
  type PutmanPlusTotpChallenge,
} from "./putmanPlusAuth.ts";
import { randomBytes } from "@noble/hashes/utils";
import {
  createAccountKeys,
  decryptValue,
  encryptValue,
  fingerprint,
  fromBase64,
  keyCheckValue,
  replaceRecoveryKey,
  rewrapForPassword,
  toBase64,
  unlockWithPassword,
  unlockWithRecoveryKey,
  type KeyProgress,
} from "./putmanPlusCrypto.ts";
import { putmanPlusCloud } from "./putmanPlusCloud.ts";

/** One synced collection on this device. Values are JSON text; absent means deleted. */
export interface PutmanPlusAdapter {
  readonly collection: PutmanPlusCollection;
  /** Values cross the wire and sit in sync state only encrypted or fingerprinted. */
  readonly encrypted?: boolean;
  /**
   * The ids this device manages, when it handles only part of the collection. Synced ids it
   * doesn't own, such as a setting from a newer version or another platform, are left alone
   * instead of looking deleted. Defaults to every id.
   */
  owns?(id: string): boolean;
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

/** The synced item id for a server, so every device names the same address the same way. */
export function putmanPlusServerId(server: PutmanPlusServer) {
  if (server.kind === "ssh") return `ssh:${server.alias}`;
  if (server.kind === "https")
    return `https:${server.url.slice("https://".length).replace(/\/$/, "")}`;
  return "assistant";
}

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
  tracks: (key: string) => boolean,
  now: number,
): PutmanPlusSyncState {
  const pending = { ...state.pending };
  const keys = new Set([...local.keys(), ...Object.keys(state.known)]);
  for (const key of keys) {
    if (!tracks(key)) continue;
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
  deferred: ReadonlyArray<{ collection: string; id: string }> = [],
) {
  const known = { ...state.known };
  const pending = { ...state.pending };
  const apply = new Map<string, string | null>();
  const lost = new Map(superseded.map((item) => [syncKey(item.collection, item.id), item]));
  // Lost too, but the reply had no room for the cloud copy: stay pending and push again.
  const later = new Set(deferred.map((item) => syncKey(item.collection, item.id)));
  for (const change of sent) {
    if (later.has(change.key)) continue;
    const cloud = lost.get(change.key);
    known[change.key] = cloud ? cloud.value : change.value;
    if (pending[change.key]?.changedAt === change.changedAt) {
      delete pending[change.key];
      if (cloud) apply.set(change.key, cloud.value);
    }
  }
  return { state: { ...state, known, pending }, apply };
}

/** Splits pending edits into pushes the cloud accepts, by count and by UTF-8 size. */
export function pushBatches<T extends { readonly wire: string | null }>(entries: readonly T[]) {
  const batches: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  let wireBytes = 0;
  for (const entry of entries) {
    const size = putmanPlusValueBytes(entry.wire);
    // The value dominates; ids, timestamps and framing stay well under a kilobyte per change.
    const wire = putmanPlusWireBytes(entry.wire) + 1024;
    const full =
      current.length === PUTMAN_PLUS_MAX_PUSH_CHANGES ||
      bytes + size > PUTMAN_PLUS_MAX_PUSH_BYTES ||
      wireBytes + wire > PUTMAN_PLUS_MAX_PUSH_WIRE_BYTES;
    if (current.length > 0 && full) {
      batches.push(current);
      current = [];
      bytes = 0;
      wireBytes = 0;
    }
    current.push(entry);
    bytes += size;
    wireBytes += wire;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export interface PutmanPlusSession {
  readonly email: string;
  readonly refreshToken: string;
  /** Base64 account key; kept with the refresh token so a restart needs no password. */
  readonly accountKey?: string;
  /** Base64 key for this device's own encrypted copies, which outlive an account key reset. */
  readonly deviceKey?: string;
}

export interface PutmanPlusStorage {
  readSession(): Promise<PutmanPlusSession | null>;
  writeSession(session: PutmanPlusSession): Promise<void>;
  clearSession(): Promise<void>;
  readState(): PutmanPlusSyncState | null;
  writeState(state: PutmanPlusSyncState | null): void;
}

export type PutmanPlusStatus =
  /** `restoring`: the saved session has not been read yet, so this may turn out signed in. */
  | { readonly state: "signedOut"; readonly restoring?: true }
  | {
      readonly state: "syncing" | "synced" | "offline" | "error";
      readonly email: string;
      readonly lastSyncedAt: number | null;
      /** `locked`: encrypted items wait for the password or recovery key on this device. */
      readonly keys: "ready" | "locked" | "missing";
      readonly error?: string;
    };

/** `needsCode`: the account has 2-step sign-in; finish with `confirmSignInCode`. */
export type PutmanPlusSignInResult =
  | { readonly needsCode: false; readonly recoveryKey?: string }
  | { readonly needsCode: true };

interface ClientOptions {
  readonly deviceId: string;
  readonly device: PutmanPlusDeviceRegistration;
  readonly storage: PutmanPlusStorage;
  readonly adapters: readonly PutmanPlusAdapter[];
  readonly cloud?: PutmanPlusCloudConfig;
  readonly fetch?: typeof fetch;
  readonly WebSocket?: typeof WebSocket;
  /** Progress of password key derivation, for devices where it takes seconds. */
  readonly onKeyProgress?: KeyProgress;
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
  let status: PutmanPlusStatus = { state: "signedOut", restoring: true };
  let session: PutmanPlusSession | null = null;
  let tokens: PutmanPlusTokens | null = null;
  let socket: WebSocket | null = null;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let unsubscribe: Array<() => void> = [];
  let running: Promise<void> | null = null;
  let again = false;
  let lastSyncedAt: number | null = null;
  let generation = 0;
  // Bumped on unlock, so a sync that started while locked can't save over the reset cursor.
  let keyEpoch = 0;
  let accountKey: Uint8Array | null = null;
  let keys: "ready" | "locked" | "missing" = "missing";
  // A sign-in waiting for its authenticator code. The password stays in memory only until then:
  // it opens the account key afterwards, and lets an expired Cognito session start over.
  let pendingSignIn: {
    readonly email: string;
    readonly password: string;
    challenge: PutmanPlusTotpChallenge;
  } | null = null;
  const encryptedCollections = new Set(
    options.adapters.filter((adapter) => adapter.encrypted).map((adapter) => adapter.collection),
  );
  // While locked, encrypted collections sit out entirely, so nothing reads as deleted.
  const activeCollections = () =>
    accountKey
      ? collections
      : new Set([...collections].filter((c) => !encryptedCollections.has(c)));
  const tracks = (key: string) => {
    const { collection, id } = splitKey(key);
    if (!activeCollections().has(collection)) return false;
    return options.adapters.some(
      (adapter) => adapter.collection === collection && (adapter.owns?.(id) ?? true),
    );
  };

  const setStatus = (next: PutmanPlusStatus) => {
    status = next;
    for (const listener of listeners) listener(next);
  };
  const report = (state: "syncing" | "synced" | "offline" | "error", error?: string) => {
    if (session)
      setStatus({ state, email: session.email, lastSyncedAt, keys, ...(error ? { error } : {}) });
  };

  async function accessToken() {
    if (!session) throw new PutmanPlusApiError(401, "Sign in to your Stoke account.");
    if (tokens && Date.now() < tokens.expiresAt) return tokens.accessToken;
    tokens = await auth.refresh(session.refreshToken);
    return tokens.accessToken;
  }

  async function api<T>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
    const token = await accessToken();
    let response: Response;
    try {
      response = await http(cloud.apiUrl + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new PutmanPlusApiError(0, "Could not reach your Stoke account.");
    }
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      if (response.status === 401) {
        tokens = null;
        // The cloud also refuses tokens minted in the second of "sign out everywhere"; one
        // refreshed after that second works, and a revoked session fails the refresh instead.
        if (retry) {
          await new Promise((resolve) => setTimeout(resolve, 1050 - (Date.now() % 1000)));
          return api<T>(method, path, body, false);
        }
      }
      throw new PutmanPlusApiError(response.status, data.error ?? `HTTP ${response.status}`);
    }
    return data as T;
  }

  /** Sync values per item, plus the plaintext behind each encrypted item's fingerprint. */
  const readLocal = () => {
    const values = new Map<string, string>();
    const plain = new Map<string, string>();
    for (const adapter of options.adapters) {
      if (adapter.encrypted && !accountKey) continue;
      for (const [id, value] of adapter.read()) {
        const key = syncKey(adapter.collection, id);
        if (adapter.encrypted && accountKey) {
          plain.set(key, value);
          values.set(key, fingerprint(accountKey, key, value));
        } else values.set(key, value);
      }
    }
    return { values, plain };
  };

  /** Decrypts pulled items into fingerprints for merging; drops ones this key cannot open. */
  function openRemote(items: readonly PutmanPlusItem[]) {
    const opened: PutmanPlusItem[] = [];
    const plain = new Map<string, string>();
    for (const item of items) {
      if (!encryptedCollections.has(item.collection) || item.value === null) {
        if (accountKey || !encryptedCollections.has(item.collection)) opened.push(item);
        continue;
      }
      if (!accountKey) continue;
      const key = syncKey(item.collection, item.id);
      try {
        const text = decryptValue(accountKey, key, item.value);
        plain.set(key, text);
        opened.push({ ...item, value: fingerprint(accountKey, key, text) });
      } catch {
        // Sealed with an account key that was since replaced; the next local edit overwrites it.
      }
    }
    return { opened, plain };
  }

  async function applyLocal(
    changes: ReadonlyMap<string, string | null>,
    plain: ReadonlyMap<string, string>,
  ) {
    for (const adapter of options.adapters) {
      const mine = [...changes]
        .map(([key, value]) => ({ key, ...splitKey(key), value }))
        .filter((change) => change.collection === adapter.collection)
        .flatMap(({ key, id, value }) => {
          if (!adapter.encrypted || value === null) return [{ id, value }];
          const text = plain.get(key);
          return text === undefined ? [] : [{ id, value: text }];
        });
      if (mine.length > 0) await adapter.apply(mine);
    }
  }

  const save = (
    state: PutmanPlusSyncState,
    started: { readonly generation: number; readonly keyEpoch: number },
  ) => {
    if (started.generation !== generation || started.keyEpoch !== keyEpoch) return false;
    options.storage.writeState(state);
    return true;
  };

  /** Stamps local edits as they happen, so offline edits keep their real time. */
  function recordLocal() {
    const state = options.storage.readState();
    if (!session || !state?.initialized) return state ?? emptySyncState;
    const next = detectLocalChanges(state, readLocal().values, tracks, Date.now());
    options.storage.writeState(next);
    return next;
  }

  // Each step saves state before touching local data, so the adapters' own change events
  // see the new agreed values and are not mistaken for edits.
  /** Locks this device when another one replaced the account key. */
  async function checkKeys() {
    const { envelope } = await api<PutmanPlusKeysResponse>("GET", "/v1/keys");
    if (envelope && accountKey && envelope.keyCheck !== keyCheckValue(accountKey))
      await setAccountKey(null);
    keys = !envelope ? "missing" : accountKey ? "ready" : "locked";
  }

  async function syncOnce() {
    const started = { generation, keyEpoch };
    await checkKeys();
    let state = recordLocal();
    let more = true;
    while (more) {
      const page = await api<PutmanPlusPullResponse>("GET", `/v1/items?since=${state.cursor}`);
      const { opened, plain } = openRemote(page.items);
      const merged = mergeRemote(state, readLocal().values, opened, page.seq);
      if (!save(merged.state, started)) return;
      await applyLocal(merged.apply, plain);
      state = merged.state;
      more = page.more;
    }
    // A first sync restores the cloud copy, then uploads only what the cloud lacks.
    if (!state.initialized) {
      state = detectLocalChanges(
        { ...state, initialized: true },
        readLocal().values,
        tracks,
        Date.now(),
      );
      if (!save(state, started)) return;
    }
    const local = readLocal();
    const entries = Object.entries(state.pending).flatMap(([key, change]) => {
      const { collection } = splitKey(key);
      if (!encryptedCollections.has(collection) || change.value === null)
        return activeCollections().has(collection) ? [{ key, ...change, wire: change.value }] : [];
      const text = local.plain.get(key);
      // A fingerprint with no matching plaintext is stale; the next pass records the new edit.
      if (!accountKey || text === undefined || fingerprint(accountKey, key, text) !== change.value)
        return [];
      return [{ key, ...change, wire: encryptValue(accountKey, key, text) }];
    });
    for (const sent of pushBatches(entries)) {
      const changes: PutmanPlusChange[] = sent.map(({ key, wire, changedAt }) => ({
        ...splitKey(key),
        value: wire,
        changedAt,
      }));
      const result = await api<PutmanPlusPushResponse>("POST", "/v1/items", {
        deviceId: options.deviceId,
        changes,
      });
      const { opened, plain } = openRemote(result.superseded);
      const deferred = result.deferred ?? [];
      const settled = settlePush(options.storage.readState() ?? state, sent, opened, deferred);
      if (!save(settled.state, started)) return;
      await applyLocal(settled.apply, plain);
      state = settled.state;
      // Edits whose cloud copies didn't fit the reply go round again until all have settled.
      if (deferred.length > 0) again = true;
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

  async function setAccountKey(next: Uint8Array | null) {
    accountKey = next;
    if (session) {
      const { accountKey: _old, ...rest } = session;
      session = next ? { ...rest, accountKey: toBase64(next) } : rest;
      await options.storage.writeSession(session);
    }
    if (!next) return;
    // Pull everything again, so encrypted items skipped while locked get their turn.
    keyEpoch++;
    const state = options.storage.readState();
    if (state) options.storage.writeState({ ...state, cursor: 0 });
    if (running) again = true;
  }

  const readKeys = () => api<PutmanPlusKeysResponse>("GET", "/v1/keys");
  const writeKeys = (envelope: PutmanPlusKeyEnvelope, revision: number) =>
    api<{ revision: number }>("PUT", "/v1/keys", { envelope, revision });

  /** Unlocks with the password, creating the account key on the first sign-in anywhere. */
  async function establishKeys(password: string): Promise<{ recoveryKey?: string }> {
    const { envelope, revision } = await readKeys();
    if (!envelope) {
      const created = await createAccountKeys(password, options.onKeyProgress);
      try {
        await writeKeys(created.envelope, revision);
      } catch (error) {
        // Another device created the key first; unlock with that one.
        if (error instanceof PutmanPlusApiError && error.status === 409)
          return establishKeys(password);
        throw error;
      }
      await setAccountKey(created.accountKey);
      keys = "ready";
      return { recoveryKey: created.recoveryKey };
    }
    try {
      await setAccountKey(await unlockWithPassword(envelope, password, options.onKeyProgress));
      keys = "ready";
    } catch {
      // A password reset leaves the key wrapped by the old password; the recovery key opens it.
      keys = "locked";
    }
    return {};
  }

  async function signOutLocally() {
    stop();
    pendingSignIn = null;
    session = null;
    tokens = null;
    lastSyncedAt = null;
    accountKey = null;
    keys = "missing";
    await options.storage.clearSession();
    options.storage.writeState(null);
    setStatus({ state: "signedOut" });
  }

  async function begin(email: string, next: PutmanPlusTokens, password: string) {
    stop();
    accountKey = null;
    session = {
      email: email.trim().toLowerCase(),
      refreshToken: next.refreshToken,
      deviceKey: toBase64(randomBytes(32)),
    };
    tokens = next;
    await options.storage.writeSession(session);
    options.storage.writeState(null);
    const result = await establishKeys(password);
    report("syncing");
    start();
    return result;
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
      // A store that can't be read means signing in again, not waiting for it forever.
      const saved = await options.storage.readSession().catch(() => null);
      if (!saved) return setStatus({ state: "signedOut" });
      session = saved.deviceKey ? saved : { ...saved, deviceKey: toBase64(randomBytes(32)) };
      if (session !== saved) await options.storage.writeSession(session);
      accountKey = saved.accountKey ? fromBase64(saved.accountKey) : null;
      report("syncing");
      start();
    },
    /** Returns the recovery key when this sign-in created the account key; show it once. */
    async signIn(email: string, password: string): Promise<PutmanPlusSignInResult> {
      pendingSignIn = null;
      const step: PutmanPlusSignInStep = await auth.signIn(email, password);
      if (step.kind === "totp") {
        pendingSignIn = { email, password, challenge: step.challenge };
        return { needsCode: true };
      }
      return { needsCode: false, ...(await begin(email, step.tokens, password)) };
    },
    /** Finishes a 2-step sign-in with the authenticator's current code. */
    async confirmSignInCode(code: string): Promise<{ recoveryKey?: string }> {
      const pending = pendingSignIn;
      if (!pending) throw new PutmanPlusAuthError("SessionExpired", "Sign in again.");
      let next: PutmanPlusTokens;
      try {
        next = await auth.answerTotp(pending.challenge, code);
      } catch (error) {
        if (!(error instanceof PutmanPlusAuthError && error.code === "SessionExpired")) throw error;
        // Cognito gives the second step a few minutes. The code is still good, so run the
        // password step again and answer the new challenge with it.
        const step = await auth.signIn(pending.email, pending.password);
        if (step.kind === "signedIn") next = step.tokens;
        else {
          pending.challenge = step.challenge;
          next = await auth.answerTotp(step.challenge, code);
        }
      }
      pendingSignIn = null;
      return begin(pending.email, next, pending.password);
    },
    /** Drops a sign-in that was waiting for its code. */
    cancelSignIn() {
      pendingSignIn = null;
    },
    /** 2-step sign-in with an authenticator app (TOTP), for the signed-in account. */
    twoStep: {
      enabled: async () => auth.twoStepEnabled(await accessToken()),
      /** The secret and otpauth:// link to show as a QR code. Nothing changes until `finish`. */
      async begin() {
        if (!session) throw new PutmanPlusApiError(401, "Sign in to your Stoke account.");
        const secret = await auth.associateTotp(await accessToken());
        return { secret, uri: totpSetupUri(session.email, secret) };
      },
      finish: async (code: string) => auth.enableTotp(await accessToken(), code),
      /** Turning it off takes the password again, checked by Cognito, not just this session. */
      async turnOff(password: string) {
        if (!session) throw new PutmanPlusApiError(401, "Sign in to your Stoke account.");
        const step = await auth.signIn(session.email, password);
        // An account without 2-step gets a whole new session from the check; end it right away.
        if (step.kind === "signedIn")
          await auth.revoke(step.tokens.refreshToken).catch(() => undefined);
        await auth.disableTotp(await accessToken());
      },
    },
    /** The account key, for data sealed outside the item sync such as chat transcripts. */
    accountKey: () => accountKey,
    putChatBlob: (blobId: string, data: string) => api("PUT", `/v1/chats/${blobId}`, { data }),
    getChatBlob: (blobId: string) =>
      api<{ data: string }>("GET", `/v1/chats/${blobId}`).then((result) => result.data),
    deleteChatBlob: (blobId: string) => api("DELETE", `/v1/chats/${blobId}`),
    /** The device key, for adapters that keep encrypted copies on this device. */
    deviceKey: () => (session?.deviceKey ? fromBase64(session.deviceKey) : null),
    /** For accounts made before encryption: creates the key, returning its recovery key. */
    async setUpKeys(password: string) {
      const result = await establishKeys(password);
      await sync();
      return result;
    },
    async unlock(password: string) {
      const { envelope } = await readKeys();
      if (!envelope) return;
      await setAccountKey(await unlockWithPassword(envelope, password, options.onKeyProgress));
      keys = "ready";
      await sync();
    },
    /** After a password reset: opens the key with the recovery key and rewraps it for the password. */
    async unlockWithRecoveryKey(recoveryKey: string, password: string) {
      const { envelope, revision } = await readKeys();
      if (!envelope) return;
      const key = unlockWithRecoveryKey(envelope, recoveryKey);
      await writeKeys(
        await rewrapForPassword(envelope, key, password, options.onKeyProgress),
        revision,
      );
      await setAccountKey(key);
      keys = "ready";
      await sync();
    },
    /** Starts over with a new key; secrets sealed with the old one become unreadable. */
    async resetEncryption(password: string) {
      const { revision } = await readKeys();
      const created = await createAccountKeys(password, options.onKeyProgress);
      await writeKeys(created.envelope, revision);
      await setAccountKey(created.accountKey);
      keys = "ready";
      await sync();
      return created.recoveryKey;
    },
    async newRecoveryKey() {
      const { envelope, revision } = await readKeys();
      if (!envelope || !accountKey)
        throw new PutmanPlusApiError(409, "Unlock your Stoke account first.");
      const replaced = replaceRecoveryKey(envelope, accountKey);
      await writeKeys(replaced.envelope, revision);
      return replaced.recoveryKey;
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
      if (!accountKey) return;
      const { envelope, revision } = await readKeys();
      if (envelope)
        await writeKeys(
          await rewrapForPassword(envelope, accountKey, password, options.onKeyProgress),
          revision,
        );
    },
    devices: () =>
      api<{ devices: PutmanPlusDevice[] }>("GET", "/v1/devices").then((r) => r.devices),
    /** With `server`, also a pass that server accepts for adding a teammate. */
    plan: (server?: string) =>
      api<StokePlusPlan>(
        "GET",
        server === undefined ? "/v1/plan" : `/v1/plan?server=${encodeURIComponent(server)}`,
      ),
    checkoutUrl: () => api<{ url: string }>("POST", "/v1/checkout").then((r) => r.url),
    billingPortalUrl: () => api<{ url: string }>("POST", "/v1/billing-portal").then((r) => r.url),
    forgetDevice: (id: string) => api("DELETE", `/v1/devices/${encodeURIComponent(id)}`),
  };
}

export type PutmanPlusClient = ReturnType<typeof createPutmanPlusClient>;
