import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type EnvironmentId,
} from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  decodeServerLoginGrant,
  decodeServerLoginRequest,
  environmentsToGrant,
  isServerLoginRequestId,
  serverLoginGrantId,
  type ServerLoginGrant,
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
import { putmanPlus, readSecrets, subscribeSecrets, writeSecrets } from "./putmanPlus";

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
      input: { label: `${request.deviceName} (PutmanPlus)`.slice(0, 100), scopes },
    },
    { label: "Sign a device in to a server through PutmanPlus", reportFailure: false },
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

// Each request is answered once per server, even when making the link failed.
const attempted = new Set<string>();

async function answerRequests() {
  const status = putmanPlus().getStatus();
  if (status.state === "signedOut" || status.keys !== "ready") return;
  const secrets = readSecrets();
  const requests = [...secrets].flatMap(([id, value]) =>
    isServerLoginRequestId(id) ? Option.toArray(decodeServerLoginRequest(value)) : [],
  );
  if (requests.length === 0) return;
  const servers = eligibleServers();
  if (servers.size === 0) return;
  for (const request of requests) {
    const grants = new Map<string, ServerLoginGrant>();
    for (const environmentId of servers.keys()) {
      const value = secrets.get(serverLoginGrantId(request.deviceId, environmentId));
      const grant = value === undefined ? Option.none() : decodeServerLoginGrant(value);
      if (Option.isSome(grant)) grants.set(environmentId, grant.value);
    }
    const missing = environmentsToGrant({
      request,
      eligible: [...servers.keys()],
      grants,
      nowMs: Date.now(),
    });
    for (const environmentId of missing as EnvironmentId[]) {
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
      if (grant) writeSecrets([{ id, value: JSON.stringify(grant) }]);
    }
  }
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
const schedule = () => {
  if (debounce) clearTimeout(debounce);
  // Presentations change on every server event; a short wait batches them.
  debounce = setTimeout(() => void run(), 1_500);
};

let started = false;
/**
 * Answers sign-in requests from the account's other devices, such as a new phone, with one-time
 * pairing links for the servers this device is signed in to. Automatic by the owner's choice.
 */
export function startServerLogins() {
  if (started) return;
  started = true;
  subscribeSecrets(schedule);
  subscribeAtomChanges(environmentPresentations.presentationsAtom, schedule);
  putmanPlus().subscribe(schedule);
  schedule();
}
