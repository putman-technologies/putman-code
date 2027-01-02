import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type EnvironmentId,
} from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  answerServerLoginPrompt,
  decodeAnyServerLoginGrant,
  decodeServerLoginDecision,
  decodeServerLoginModeRecord,
  decodeServerLoginRequest,
  defaultLocalServerLoginMode,
  environmentsToGrant,
  isServerLoginPendingFrom,
  isServerLoginRequestId,
  isServerLoginDecisionId,
  LocalServerLoginMode,
  nextLocalServerLoginMode,
  RememberedPhones,
  SERVER_LOGIN_MODE_ID,
  serverLoginAction,
  serverLoginDecisionId,
  serverLoginGrantId,
  serverLoginGrantValue,
  serverLoginPendingId,
  type ServerLoginDecision,
  type ServerLoginGrant,
  type ServerLoginMode,
  type ServerLoginModeRecord,
  type ServerLoginPending,
  type ServerLoginRequest,
} from "@t3tools/shared/putmanPlusServerLogins";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { useSyncExternalStore } from "react";

import {
  desktopPhonePairingOrigin,
  remotePairingEndpoints,
  resolveDesktopPairingUrl,
} from "../components/settings/pairingUrls";
import { appAtomRegistry, subscribeAtomChanges } from "../rpc/atomRegistry";
import { authEnvironment } from "../state/auth";
import { readEnvironment, readPrimaryEnvironmentId } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { readEnvironmentScope } from "../state/session";
import {
  putmanPlus,
  putmanPlusDevice,
  readSecrets,
  subscribeSecrets,
  writeSecrets,
} from "./putmanPlus";
import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";

interface EligibleServer {
  readonly label: string;
  /**
   * An address the asking device can reach on its own, such as the server's tailnet name, or null
   * when there is none. Looked up only when a link is needed.
   */
  readonly endpointUrl: () => Promise<string | null>;
}

const LOCAL_SERVER_CHECK_MS = 60_000;
let localServer: { readonly origin: string | null; readonly checkedAt: number } | null = null;
const localServerListeners = new Set<() => void>();

/** Where phones can reach this desktop's own backend, or null when it serves only this computer. */
async function localServerOrigin(maxAgeMs = LOCAL_SERVER_CHECK_MS): Promise<string | null> {
  const bridge = window.desktopBridge;
  if (!bridge) return null;
  if (localServer && Date.now() - localServer.checkedAt < maxAgeMs) return localServer.origin;
  const endpoints = await bridge.getAdvertisedEndpoints().catch(() => []);
  const origin = desktopPhonePairingOrigin(endpoints);
  const changed = localServer?.origin !== origin;
  localServer = { origin, checkedAt: Date.now() };
  if (changed) for (const listener of localServerListeners) listener();
  return origin;
}

const subscribeLocalServer = (listener: () => void) => {
  localServerListeners.add(listener);
  // Settings that show the answer check again when they open.
  void localServerOrigin();
  return () => {
    localServerListeners.delete(listener);
  };
};

/**
 * Whether phones can reach this computer's own server, for the PutmanPlus settings. Null outside
 * the desktop app and until the first check.
 */
export function useLocalServerReachable(): boolean | null {
  const origin = useSyncExternalStore(subscribeLocalServer, () =>
    localServer === null ? undefined : localServer.origin,
  );
  return origin === undefined ? null : origin !== null;
}

/**
 * Servers this device can sign others in to: connected, and where its session may create pairing
 * links. Remote servers need an address that works without this device's SSH tunnel. The desktop's
 * own backend counts when it accepts connections from the network.
 */
function eligibleServers(): Map<EnvironmentId, EligibleServer> {
  const primary = readPrimaryEnvironmentId();
  const servers = new Map<EnvironmentId, EligibleServer>();
  for (const environmentId of appAtomRegistry
    .get(environmentPresentations.presentationsAtom)
    .keys()) {
    const environment = readEnvironment(environmentId);
    if (environment?.connection.phase !== "connected" || environment.serverConfig === null)
      continue;
    if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) continue;
    if (environmentId === primary) {
      if (window.desktopBridge)
        servers.set(environmentId, {
          label: environment.label,
          endpointUrl: () => localServerOrigin(),
        });
      continue;
    }
    const endpoint = remotePairingEndpoints(environment)[0];
    if (endpoint)
      servers.set(environmentId, {
        label: environment.label,
        endpointUrl: async () => endpoint.httpBaseUrl,
      });
  }
  return servers;
}

async function makeGrant(
  request: ServerLoginRequest,
  environmentId: EnvironmentId,
  server: EligibleServer,
  endpointUrl: string,
): Promise<ServerLoginGrant | null> {
  const scopes = AuthStandardClientScopes.filter((scope) =>
    readEnvironmentScope(environmentId, scope),
  );
  if (scopes.length === 0) return null;
  const result = await runAtomCommand(
    appAtomRegistry,
    authEnvironment.createPairingCredential,
    {
      environmentId,
      input: { label: `${request.deviceName} (Stoke account)`.slice(0, 100), scopes },
    },
    { label: "Sign a device in to a server through the Stoke account", reportFailure: false },
  );
  if (result._tag !== "Success") return null;
  return {
    v: 1,
    environmentId,
    label: server.label,
    pairingUrl: resolveDesktopPairingUrl(endpointUrl, result.value.credential),
    expiresAt: DateTime.formatIso(result.value.expiresAt),
    requestedAt: request.requestedAt,
  };
}

const modeKey = "putmancode:putmanplus:new-phones";
const allowedPhonesKey = "putmancode:putmanplus:allowed-phones";

const readMode = () =>
  readLocalStorageValue(modeKey, defaultLocalServerLoginMode, LocalServerLoginMode);
const readAllowedPhones = () => readLocalStorageValue(allowedPhonesKey, {}, RememberedPhones);

/**
 * "New phones" on this computer. Stored here, not synced in: anyone with the password can write
 * synced data, so only this computer's own setting can let phones in without asking.
 */
export function setServerLoginMode(mode: ServerLoginMode) {
  const record: ServerLoginModeRecord = {
    v: 1,
    mode,
    changedAt: Date.now(),
    computer: putmanPlusDevice().name,
  };
  const value = JSON.stringify(record);
  writeLocalStorageValue(
    modeKey,
    { mode, changedAt: record.changedAt, applied: value },
    defaultLocalServerLoginMode,
    LocalServerLoginMode,
  );
  // Other computers take "ask" from this; "automatic" stays a choice made on each computer.
  writeSecrets([{ id: SERVER_LOGIN_MODE_ID, value }]);
  schedule();
}

/** Phones this computer's user allowed; they get new servers without asking again. */
export function useAllowedPhones() {
  const [phones] = useLocalStorage(allowedPhonesKey, {}, RememberedPhones);
  return Object.entries(phones)
    .map(([deviceId, phone]) => ({ deviceId, ...phone }))
    .toSorted((a, b) => b.allowedAt.localeCompare(a.allowedAt));
}

export function forgetAllowedPhone(deviceId: string) {
  writeLocalStorageValue(
    allowedPhonesKey,
    (phones) => Object.fromEntries(Object.entries(phones).filter(([id]) => id !== deviceId)),
    {},
    RememberedPhones,
  );
}

/** One phone waiting for this computer's user to allow or deny it. */
export interface PhoneApprovalPrompt {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly requestedAt: string;
  readonly boxKey: string | undefined;
  /** Names of this computer's servers the phone would get. */
  readonly servers: ReadonlyArray<string>;
  /** The id of a phone allowed before, sent with a different key. */
  readonly keyChanged: boolean;
}

export type DeniedPhone = ServerLoginDecision;

interface ApprovalState {
  readonly mode: ServerLoginMode;
  readonly prompts: ReadonlyArray<PhoneApprovalPrompt>;
  readonly denied: ReadonlyArray<DeniedPhone>;
  /** Another computer chose "automatic" last; this one keeps its own choice. */
  readonly automaticElsewhere: string | null;
}

let approvalState: ApprovalState = {
  mode: "ask",
  prompts: [],
  denied: [],
  automaticElsewhere: null,
};
const approvalListeners = new Set<() => void>();
function setApprovalState(next: ApprovalState) {
  if (JSON.stringify(next) === JSON.stringify(approvalState)) return;
  approvalState = next;
  for (const listener of approvalListeners) listener();
}

/** Prompts, denials and the mode, for the approval dialog and the PutmanPlus settings. */
export const usePhoneApprovals = () =>
  useSyncExternalStore(
    (listener) => {
      approvalListeners.add(listener);
      return () => {
        approvalListeners.delete(listener);
      };
    },
    () => approvalState,
  );

// Requests this computer's user allowed, for devices whose approval can't be remembered by key.
const allowedHere = new Set<string>();
// Prompts put off with "Decide later"; they come back when the phone asks again.
const later = new Set<string>();
const requestKey = (deviceId: string, requestedAt: string) => `${deviceId}@${requestedAt}`;

function readDecision(secrets: ReadonlyMap<string, string>, deviceId: string) {
  const value = secrets.get(serverLoginDecisionId(deviceId));
  return value === undefined ? undefined : Option.getOrUndefined(decodeServerLoginDecision(value));
}

/**
 * The user's answer to a prompt. The first answer on any computer wins: a prompt someone already
 * answered elsewhere just closes. Allow remembers the phone by its key and makes the links; Deny is
 * synced, so no computer asks about that phone again until it asks again itself.
 */
export function answerPhoneApproval(
  prompt: PhoneApprovalPrompt,
  answer: "allow" | "deny" | "later",
) {
  const key = requestKey(prompt.deviceId, prompt.requestedAt);
  if (answer === "later") later.add(key);
  else {
    const result = answerServerLoginPrompt({
      prompt,
      answer,
      current: readDecision(readSecrets(), prompt.deviceId),
      computer: putmanPlusDevice(),
      nowIso: new Date().toISOString(),
    });
    if (result) {
      if (answer === "allow") allowedHere.add(key);
      const remember = result.remember;
      if (remember)
        writeLocalStorageValue(
          allowedPhonesKey,
          (phones) => ({ ...phones, [prompt.deviceId]: remember }),
          {},
          RememberedPhones,
        );
      else if (answer === "deny") forgetAllowedPhone(prompt.deviceId);
      writeSecrets(result.changes);
    }
  }
  setApprovalState({
    ...approvalState,
    prompts: approvalState.prompts.filter((entry) => entry.deviceId !== prompt.deviceId),
  });
  schedule(0);
}

/** Lifts a denial, so the phone gets a prompt again the next time it asks. */
export function undoPhoneDenial(deviceId: string) {
  writeSecrets([{ id: serverLoginDecisionId(deviceId), value: null }]);
  schedule(0);
}

// Each request is answered once per server, even when making the link failed.
const attempted = new Set<string>();

async function grantServers(
  request: ServerLoginRequest,
  environmentIds: ReadonlyArray<EnvironmentId>,
  servers: ReadonlyMap<EnvironmentId, EligibleServer>,
) {
  for (const environmentId of environmentIds) {
    const id = serverLoginGrantId(request.deviceId, environmentId);
    const attempt = `${id}@${request.requestedAt}`;
    if (attempted.has(attempt)) continue;
    const server = servers.get(environmentId)!;
    // A server phones can't reach yet is tried again once it can be, such as after network
    // access is turned on.
    const endpointUrl = await server.endpointUrl();
    if (!endpointUrl) continue;
    attempted.add(attempt);
    const grant = await makeGrant(request, environmentId, server, endpointUrl);
    if (!grant) continue;
    try {
      writeSecrets([{ id, value: serverLoginGrantValue(request, id, grant) }]);
    } catch {
      // A key nothing can be sealed to; that request gets no link, the others still do.
    }
  }
}

function deniedPhones(secrets: ReadonlyMap<string, string>): DeniedPhone[] {
  return [...secrets].flatMap(([id, value]) => {
    if (!isServerLoginDecisionId(id)) return [];
    const decision = decodeServerLoginDecision(value);
    return Option.isSome(decision) && decision.value.decision === "denied" ? [decision.value] : [];
  });
}

async function answerRequests() {
  const status = putmanPlus().getStatus();
  if (status.state === "signedOut" || status.keys !== "ready") {
    setApprovalState({ mode: readMode().mode, prompts: [], denied: [], automaticElsewhere: null });
    return;
  }
  const secrets = readSecrets();
  // A switch back to "ask" on another computer applies here too; "automatic" never does.
  const syncedMode = secrets.get(SERVER_LOGIN_MODE_ID);
  const local = readMode();
  const nextMode = nextLocalServerLoginMode(local, syncedMode, Date.now());
  if (nextMode !== local)
    writeLocalStorageValue(modeKey, nextMode, defaultLocalServerLoginMode, LocalServerLoginMode);
  const mode = nextMode.mode;
  const record =
    syncedMode === undefined
      ? undefined
      : Option.getOrUndefined(decodeServerLoginModeRecord(syncedMode));
  const automaticElsewhere =
    mode === "ask" && record?.mode === "automatic" && syncedMode !== nextMode.applied
      ? record.computer
      : null;

  const me = putmanPlusDevice();
  const mine = isServerLoginPendingFrom(me.id);
  const requests = [...secrets].flatMap(([id, value]) =>
    isServerLoginRequestId(id) ? Option.toArray(decodeServerLoginRequest(value)) : [],
  );
  const servers = eligibleServers();
  const allowedPhones = readAllowedPhones();
  const prompts: PhoneApprovalPrompt[] = [];
  const markers = new Map<string, string>();
  const nowMs = Date.now();
  for (const request of requests) {
    const grants = new Map<string, { readonly requestedAt: string }>();
    for (const environmentId of servers.keys()) {
      const value = secrets.get(serverLoginGrantId(request.deviceId, environmentId));
      const grant = value === undefined ? Option.none() : decodeAnyServerLoginGrant(value);
      if (Option.isSome(grant)) grants.set(environmentId, grant.value);
    }
    const missing = environmentsToGrant({
      request,
      eligible: [...servers.keys()],
      grants,
      nowMs,
    }) as EnvironmentId[];
    const action = serverLoginAction({
      request,
      missing,
      mode,
      remembered: allowedPhones[request.deviceId],
      allowedHere: allowedHere.has(requestKey(request.deviceId, request.requestedAt)),
      decision: readDecision(secrets, request.deviceId),
    });
    if (action.kind === "grant")
      await grantServers(request, action.environments as EnvironmentId[], servers);
    if (action.kind !== "ask") continue;
    // Only servers the phone could reach are worth a prompt; the others wait until they are.
    const reachable: string[] = [];
    for (const environmentId of action.environments as EnvironmentId[]) {
      const server = servers.get(environmentId);
      if (server && (await server.endpointUrl())) reachable.push(server.label);
    }
    if (reachable.length === 0) continue;
    const marker: ServerLoginPending = {
      v: 1,
      requestedAt: request.requestedAt,
      ...(request.boxKey ? { boxKey: request.boxKey } : {}),
      computer: me.name,
    };
    markers.set(serverLoginPendingId(request.deviceId, me.id), JSON.stringify(marker));
    if (later.has(requestKey(request.deviceId, request.requestedAt))) continue;
    prompts.push({
      deviceId: request.deviceId,
      deviceName: request.deviceName,
      requestedAt: request.requestedAt,
      boxKey: request.boxKey,
      servers: reachable,
      keyChanged: action.keyChanged,
    });
  }
  // Tell each waiting phone this computer is asking, and take back markers nobody needs now.
  const changes: Array<{ id: string; value: string | null }> = [];
  for (const [id, value] of markers) if (secrets.get(id) !== value) changes.push({ id, value });
  for (const id of secrets.keys())
    if (mine(id) && !markers.has(id)) changes.push({ id, value: null });
  if (changes.length > 0) writeSecrets(changes);
  setApprovalState({ mode, prompts, denied: deniedPhones(secrets), automaticElsewhere });
}

let running = false;
let again = false;
async function run() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      await answerRequests().catch(() => undefined);
    } while (again);
  } finally {
    running = false;
  }
}

let debounce: ReturnType<typeof setTimeout> | null = null;
function schedule(delay = 1_500) {
  if (debounce) clearTimeout(debounce);
  // Presentations change on every server event; a short wait batches them.
  debounce = setTimeout(() => void run(), delay);
}

let started = false;
/**
 * Answers sign-in requests from the account's other devices, such as a new phone, with one-time
 * pairing links for the servers this device is signed in to: after its user allows the phone, or
 * by itself when "New phones" is automatic on this computer.
 */
export function startServerLogins() {
  if (started) return;
  started = true;
  subscribeSecrets(() => schedule());
  subscribeLocalStorageKey(modeKey, () => schedule());
  subscribeLocalStorageKey(allowedPhonesKey, () => schedule());
  subscribeAtomChanges(environmentPresentations.presentationsAtom, () => schedule());
  putmanPlus().subscribe((status) => {
    // What this computer trusted belongs to the account that signed out.
    if (status.state === "signedOut") {
      allowedHere.clear();
      later.clear();
      writeLocalStorageValue(
        modeKey,
        defaultLocalServerLoginMode,
        defaultLocalServerLoginMode,
        LocalServerLoginMode,
      );
      writeLocalStorageValue(allowedPhonesKey, {}, {}, RememberedPhones);
    }
    schedule();
  });
  schedule();
}
