import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry, subscribeAtomChanges } from "../rpc/atomRegistry";
import { environmentSummaries } from "../state/presentation";
import { DESK_REPORT_INTERVAL_MS, isUsingPutmanCode, shouldReport } from "./deskPresence.logic";

const reportCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "desk-presence:report",
  tag: WS_METHODS.serverReportDeskPresence,
});

// A server refuses the report from a session without read access, which is ignored. The client's
// own copy of its access can arrive after the connection, so it isn't checked here.
function connectedServers(): ReadonlyArray<EnvironmentId> {
  return appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
}

let started = false;

/**
 * PutmanCode: tells every connected server whether the owner is at this computer, so servers hold
 * back phone alerts meanwhile. Only computers report; the phone app never does.
 */
export function startDeskPresence() {
  if (started || typeof window === "undefined") return;
  const onComputer =
    window.desktopBridge !== undefined ||
    window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!onComputer) return;
  started = true;

  // One id per window, so another window in use isn't cancelled by this one going idle.
  const clientId = randomUUID();
  let lastInputAtMs = Date.now();
  let lastReported: boolean | null = null;
  let atComputer: boolean | null = null;

  const report = (active: boolean) => {
    lastReported = active;
    for (const environmentId of connectedServers()) {
      // A server older than this request answers with an error, which is ignored.
      void runAtomCommand(
        appAtomRegistry,
        reportCommand,
        { environmentId, input: { clientId, active } },
        { label: "Tell a server whether Stoke is in use", reportFailure: false },
      ).catch(() => undefined);
    }
  };
  const isActive = () =>
    isUsingPutmanCode({
      atComputer,
      visible: document.visibilityState === "visible",
      focused: document.hasFocus(),
      lastInputAtMs,
      nowMs: Date.now(),
    });
  // Focus changes and returning from idle report at once; the interval repeats "in use".
  const reportChange = () => {
    const active = isActive();
    if (active !== lastReported) report(active);
  };
  const onInput = () => {
    lastInputAtMs = Date.now();
    // Input here proves someone is back before the desktop app's next message says so.
    if (atComputer === false) atComputer = true;
    if (lastReported !== true) reportChange();
  };

  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"] as const) {
    window.addEventListener(type, onInput, { capture: true, passive: true });
  }
  // Mouse moves are frequent; one per second is plenty to tell that someone is there.
  let lastMoveAtMs = 0;
  window.addEventListener(
    "pointermove",
    () => {
      const nowMs = Date.now();
      if (nowMs - lastMoveAtMs < 1_000) return;
      lastMoveAtMs = nowMs;
      onInput();
    },
    { capture: true, passive: true },
  );
  window.addEventListener("focus", reportChange);
  window.addEventListener("blur", reportChange);
  document.addEventListener("visibilitychange", reportChange);
  window.addEventListener("pagehide", () => report(false));
  const repeatReport = () => {
    const active = isActive();
    if (shouldReport(active, lastReported)) report(active);
  };
  window.desktopBridge?.onDeskPresence?.((present) => {
    atComputer = present;
    repeatReport();
  });
  window.setInterval(() => {
    // The desktop app's own messages set the pace once they arrive.
    if (atComputer === null) repeatReport();
  }, DESK_REPORT_INTERVAL_MS);
  // A server that just connected, such as at startup or after a restart, hears right away.
  let knownServers = "";
  subscribeAtomChanges(environmentSummaries.connectedEnvironmentIdsAtom, () => {
    const servers = connectedServers().join(" ");
    if (servers === knownServers) return;
    knownServers = servers;
    if (isActive()) report(true);
  });
  reportChange();
}
