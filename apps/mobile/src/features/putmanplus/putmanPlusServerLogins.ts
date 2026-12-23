import type { EnvironmentId } from "@t3tools/contracts";
import { isSharedAddressSpaceHost, isTailnetHost } from "@t3tools/shared/hostClassification";
import {
  decodeServerLoginDecision,
  decodeServerLoginPending,
  decodeServerLoginRequest,
  liveSkips,
  SERVER_LOGIN_REASK_MS,
  serverLoginApproval,
  serverLoginDecisionId,
  serverLoginItemKind,
  serverLoginRequestId,
  sortServerLoginGrants,
  type ServerLoginApproval,
  type ServerLoginDecision,
  type ServerLoginPending,
  type ServerLoginRequest,
} from "@t3tools/shared/putmanPlusServerLogins";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { subscribeAppActive } from "../../lib/appState";
import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { appAtomRegistry } from "../../state/atom-registry";
import { pairEnvironment } from "../../state/use-remote-environment-registry";
import {
  describeDevice,
  phoneBoxKey,
  phoneDeviceId,
  putmanPlus,
  readServerLoginItems,
  subscribeServerLoginItems,
  writeServerLoginItems,
} from "./putmanPlus";

export type ServerLoginStatus =
  | { readonly state: "idle" }
  | { readonly state: "connecting"; readonly server: string }
  | { readonly state: "failed"; readonly server: string; readonly tailnet: boolean };

let status: ServerLoginStatus = { state: "idle" };
const listeners = new Set<() => void>();
function setStatus(next: ServerLoginStatus) {
  status = next;
  for (const listener of listeners) listener();
}

/** What server sign-in is doing on this phone, for the PutmanPlus screen. */
export const useServerLoginStatus = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => status,
  );

let approval: ServerLoginApproval = { state: "idle" };
const approvalListeners = new Set<() => void>();

/** Reads this phone's decision and the computers' prompt markers into what the screen says. */
function refreshApproval() {
  const kind = serverLoginItemKind(phoneDeviceId());
  const items = ready() ? readServerLoginItems() : new Map<string, string>();
  let request: ServerLoginRequest | undefined;
  let decision: ServerLoginDecision | undefined;
  const pending: ServerLoginPending[] = [];
  for (const [id, value] of items) {
    const which = kind(id);
    if (which === "request") request = Option.getOrUndefined(decodeServerLoginRequest(value));
    if (which === "decision") decision = Option.getOrUndefined(decodeServerLoginDecision(value));
    if (which === "pending") pending.push(...Option.toArray(decodeServerLoginPending(value)));
  }
  const next = serverLoginApproval({ request, decision, pending, nowMs: Date.now() });
  if (JSON.stringify(next) === JSON.stringify(approval)) return;
  approval = next;
  for (const listener of approvalListeners) listener();
}

/** Whether a computer is asking its user about this phone, or denied it. */
export const useServerLoginApproval = () =>
  useSyncExternalStore(
    (listener) => {
      approvalListeners.add(listener);
      return () => {
        approvalListeners.delete(listener);
      };
    },
    () => approval,
  );

// Servers that failed to pair, by environment id, so they are not retried for a while.
let failures: Record<string, number> = {};

function connectedEnvironmentIds(): Set<string> {
  return new Set(appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.keys());
}

function ready() {
  const current = putmanPlus().getStatus();
  return current.state !== "signedOut" && current.keys === "ready";
}

/**
 * Keeps this phone's request current: which servers it has and skips. A fresh `requestedAt`, which
 * makes the account's computers send new links, goes out on first sign-in, when asked, and at most
 * every 15 minutes while the app is in use, so servers added later arrive too.
 */
function updateRequest(fresh: "if-due" | "now" | "no") {
  if (!ready()) return;
  const deviceId = phoneDeviceId();
  const id = serverLoginRequestId(deviceId);
  const stored = readServerLoginItems().get(id);
  const current = stored === undefined ? Option.none() : decodeServerLoginRequest(stored);
  const nowMs = Date.now();
  failures = liveSkips(failures, nowMs);
  const due =
    Option.isNone(current) ||
    nowMs - Date.parse(current.value.requestedAt) > SERVER_LOGIN_REASK_MS ||
    Number.isNaN(Date.parse(current.value.requestedAt));
  const renew = fresh === "now" || (fresh === "if-due" && due) || Option.isNone(current);
  const request: ServerLoginRequest = {
    v: 1,
    deviceId,
    deviceName: describeDevice().name,
    have: [...connectedEnvironmentIds()].sort(),
    skip: Object.keys(failures).sort(),
    requestedAt:
      renew || Option.isNone(current) ? new Date(nowMs).toISOString() : current.value.requestedAt,
    boxKey: phoneBoxKey().publicKey,
  };
  const value = JSON.stringify(request);
  if (value !== stored) writeServerLoginItems([{ id, value }]);
}

const tailnetHost = (url: string) => {
  try {
    const { hostname } = new URL(url);
    return isTailnetHost(hostname) || isSharedAddressSpaceHost(hostname);
  } catch {
    return false;
  }
};

let redeeming = false;
let redeemAgain = false;

/** Uses each live link the computers sent, then forgets it. */
async function redeemGrants() {
  if (!ready()) return;
  if (redeeming) {
    redeemAgain = true;
    return;
  }
  redeeming = true;
  try {
    do {
      redeemAgain = false;
      const kind = serverLoginItemKind(phoneDeviceId());
      const grants = [...readServerLoginItems()]
        .filter(([id]) => kind(id) === "grant")
        .map(([id, value]) => ({ id, value }));
      if (grants.length === 0) break;
      const { redeem, discard } = sortServerLoginGrants({
        grants,
        connected: connectedEnvironmentIds(),
        nowMs: Date.now(),
        boxSecretKey: phoneBoxKey().secretKey,
      });
      writeServerLoginItems(discard.map((id) => ({ id, value: null })));
      for (const { id, grant } of redeem) {
        setStatus({ state: "connecting", server: grant.label });
        const outcome = await pairEnvironment(
          grant.pairingUrl,
          grant.environmentId as EnvironmentId,
        ).catch(() => ({ ok: false, error: null }));
        writeServerLoginItems([{ id, value: null }]);
        if (outcome.ok) {
          delete failures[grant.environmentId];
          setStatus({ state: "idle" });
        } else {
          failures[grant.environmentId] = Date.now();
          setStatus({
            state: "failed",
            server: grant.label,
            tailnet: tailnetHost(grant.pairingUrl),
          });
        }
      }
      updateRequest("no");
    } while (redeemAgain);
  } finally {
    redeeming = false;
  }
}

/**
 * Asks the account's computers again now, including servers that failed before. A denial is
 * lifted, so the computers show their prompt again.
 */
export function connectMyServers() {
  failures = {};
  setStatus({ state: "idle" });
  if (ready()) writeServerLoginItems([{ id: serverLoginDecisionId(phoneDeviceId()), value: null }]);
  updateRequest("now");
  void putmanPlus().sync();
}

/**
 * Signs this phone in to the account's servers by itself: it asks through PutmanPlus, and a
 * computer signed in to those servers answers with one-time pairing links.
 */
export function installPutmanPlusServerLogins() {
  let disposed = false;
  const cleanups: Array<() => void> = [];
  // The device id and session live in the keychain, readable only once the phone is unlocked.
  void whenProtectedDataAvailable().then(() => {
    if (disposed) return;
    cleanups.push(
      subscribeServerLoginItems(() => {
        refreshApproval();
        void redeemGrants();
      }),
      putmanPlus().subscribe(() => {
        updateRequest("if-due");
        refreshApproval();
        void redeemGrants();
      }),
      appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, () => updateRequest("no")),
      subscribeAppActive(() => {
        updateRequest("if-due");
        refreshApproval();
      }),
    );
    refreshApproval();
  });
  return () => {
    disposed = true;
    for (const cleanup of cleanups) cleanup();
  };
}
