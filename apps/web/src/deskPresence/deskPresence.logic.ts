/** How long PutmanCode counts as in use after the last click, key press, scroll or mouse move. */
export const DESK_IDLE_MS = 5 * 60_000;
/** How often a window in use tells its servers so. Servers forget a report after 90 seconds. */
export const DESK_REPORT_INTERVAL_MS = 30_000;

/**
 * PutmanCode: the owner is using PutmanCode on this computer when its window is in front and was
 * used recently. Phone alerts wait while that is true.
 */
export function isUsingPutmanCode(input: {
  readonly visible: boolean;
  readonly focused: boolean;
  readonly lastInputAtMs: number;
  readonly nowMs: number;
}): boolean {
  return input.visible && input.focused && input.nowMs - input.lastInputAtMs < DESK_IDLE_MS;
}

/** Whether to send a report now: always while in use (a heartbeat), otherwise only on a change. */
export function shouldReport(active: boolean, lastReported: boolean | null): boolean {
  return active || lastReported !== false;
}
