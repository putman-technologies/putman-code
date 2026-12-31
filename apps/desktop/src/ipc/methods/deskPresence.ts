import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";

import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { DESK_PRESENCE_CHANNEL } from "../channels.ts";

const IDLE_SECONDS = 5 * 60;

/**
 * PutmanCode: tells the app's windows whether someone is at this computer, in any app. Paced from
 * here, under the server's 90-second expiry, because Chromium slows a covered window's timers.
 */
export const installDeskPresence = Effect.fn("desktop.ipc.installDeskPresence")(function* () {
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const send = (present: boolean) => electronWindow.sendAll(DESK_PRESENCE_CHANNEL, present);

  const changes = yield* Queue.sliding<boolean>(1);
  yield* powerMonitor.onSimpleEvent("lock-screen", () => Queue.offerUnsafe(changes, false));
  yield* powerMonitor.onSimpleEvent("suspend", () => Queue.offerUnsafe(changes, false));
  yield* powerMonitor.onSimpleEvent("unlock-screen", () => Queue.offerUnsafe(changes, true));
  yield* Queue.take(changes).pipe(Effect.flatMap(send), Effect.forever, Effect.forkScoped);

  // Where the system can't tell ("unknown"), windows keep judging by their own focus and input.
  yield* powerMonitor.getSystemIdleState(IDLE_SECONDS).pipe(
    Effect.flatMap((state) => (state === "unknown" ? Effect.void : send(state === "active"))),
    Effect.repeat(Schedule.spaced("30 seconds")),
    Effect.forkScoped,
  );
});
