import type {
  PutmanPlusSession,
  PutmanPlusStorage,
  PutmanPlusSyncState,
} from "@t3tools/shared/putmanPlusSync";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { randomUUID } from "../lib/utils";

const sessionKey = "putmancode:putmanplus:session";
const stateKey = "putmancode:putmanplus:state";
const deviceKey = "putmancode:putmanplus:device-id";

const Session = Schema.Struct({
  email: Schema.String,
  refreshToken: Schema.String,
  accountKey: Schema.optionalKey(Schema.String),
  deviceKey: Schema.optionalKey(Schema.String),
});
const SessionJson = Schema.fromJsonString(Session);
const State = Schema.NullOr(
  Schema.Struct({
    cursor: Schema.Number,
    initialized: Schema.Boolean,
    known: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
    pending: Schema.Record(
      Schema.String,
      Schema.Struct({ value: Schema.NullOr(Schema.String), changedAt: Schema.Number }),
    ),
  }),
);
const decodeSession = Schema.decodeUnknownSync(SessionJson);
const encodeSession = Schema.encodeSync(SessionJson);

/**
 * Desktop keeps the refresh token in the OS keychain through the main process. A browser has no
 * keychain, so the hosted and self-hosted web app keep it in this origin's storage. So does a
 * Linux desktop without a keychain, which could not open Stoke otherwise.
 */
export const putmanPlusStorage: PutmanPlusStorage = {
  async readSession() {
    const bridge = window.desktopBridge?.putmanPlusSession;
    const raw =
      (bridge ? (await bridge({ kind: "read" })).session : null) ??
      readLocalStorageValue(sessionKey, null, Schema.NullOr(Schema.String));
    if (!raw) return null;
    try {
      return decodeSession(raw);
    } catch {
      return null;
    }
  },
  async writeSession(session: PutmanPlusSession) {
    const raw = encodeSession(session);
    const bridge = window.desktopBridge?.putmanPlusSession;
    if (bridge) {
      try {
        await bridge({ kind: "write", session: raw });
        return;
      } catch (error) {
        if (!navigator.platform.startsWith("Linux")) throw error;
      }
    }
    writeLocalStorageValue(sessionKey, raw, null, Schema.NullOr(Schema.String));
  },
  async clearSession() {
    const bridge = window.desktopBridge?.putmanPlusSession;
    if (bridge) await bridge({ kind: "clear" });
    writeLocalStorageValue(sessionKey, null, null, Schema.NullOr(Schema.String));
  },
  readState: () => readLocalStorageValue(stateKey, null, State) as PutmanPlusSyncState | null,
  writeState: (state) => writeLocalStorageValue(stateKey, state, null, State),
};

export function putmanPlusDeviceId() {
  const existing = readLocalStorageValue(deviceKey, "", Schema.String);
  if (/^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
  const id = randomUUID();
  writeLocalStorageValue(deviceKey, id, "", Schema.String);
  return id;
}
