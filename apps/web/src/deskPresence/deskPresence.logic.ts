/** How long PutmanCode counts as in use after the last click, key press, scroll or mouse move. */
export const DESK_IDLE_MS = 5 * 60_000;
/** How often a window in use tells its servers so. Servers forget a report after 90 seconds. */
export const DESK_REPORT_INTERVAL_MS = 30_000;

/**
 * PutmanCode: phone alerts wait while this is true. The desktop app knows whether the owner is at
 * the computer, whichever app is in front. A browser only knows its own window, so there it takes
 * PutmanCode in front and used recently.
 */
export function isUsingPutmanCode(input: {
  /** From the desktop app; null in a browser, or until the desktop app can tell. */
  readonly atComputer: boolean | null;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly lastInputAtMs: number;
  readonly nowMs: number;
}): boolean {
  if (input.atComputer !== null) return input.atComputer;
  return input.visible && input.focused && input.nowMs - input.lastInputAtMs < DESK_IDLE_MS;
}

/** Whether to send a report now: always while in use (a heartbeat), otherwise only on a change. */
export function shouldReport(active: boolean, lastReported: boolean | null): boolean {
  return active || lastReported !== false;
}
