import { PutmanPlusSessionAction, PutmanPlusSessionResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../../electron/ElectronSafeStorage.ts";
import { PUTMAN_PLUS_SESSION_CHANNEL } from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

class PutmanPlusSessionError extends Schema.TaggedError<PutmanPlusSessionError>()(
  "PutmanPlusSessionError",
  { message: Schema.String },
) {}

export const putmanPlusSession = makeIpcMethod({
  channel: PUTMAN_PLUS_SESSION_CHANNEL,
  payload: PutmanPlusSessionAction,
  result: PutmanPlusSessionResult,
  handler: Effect.fn("desktop.ipc.putmanPlusSession")(function* (action) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const fs = yield* FileSystem.FileSystem;
    const vault = yield* ElectronSafeStorage.ElectronSafeStorage;
    const path = env.path.join(env.stateDir, "putmanplus-session.bin");
    if (action.kind === "clear") {
      yield* fs.remove(path, { force: true });
      return { session: null };
    }
    if (action.kind === "read") {
      // The Microsoft 365 profile this feature replaced kept its token here.
      yield* fs.remove(env.path.join(env.stateDir, "microsoft-profile-session.bin"), {
        force: true,
      });
      if (!(yield* fs.exists(path))) return { session: null };
      return { session: yield* vault.decryptString(yield* fs.readFile(path)) };
    }
    if (!(yield* vault.isEncryptionAvailable))
      return yield* new PutmanPlusSessionError({
        message: "Unlock your system keychain before signing in to your Stoke account.",
      });
    const encrypted = yield* vault.encryptString(action.session);
    yield* fs.makeDirectory(env.stateDir, { recursive: true });
    yield* fs.writeFile(path + ".tmp", encrypted, { mode: 0o600 });
    yield* fs.rename(path + ".tmp", path);
    return { session: action.session };
  }),
});
