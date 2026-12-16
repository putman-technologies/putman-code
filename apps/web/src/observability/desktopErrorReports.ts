import { WS_METHODS } from "@t3tools/contracts";
import { isElectron } from "../env";
import { sendErrorReport, type ErrorReportEvent } from "./errorReportEnvelope";

const dsn = import.meta.env.VITE_PUTMANCODE_ERROR_DSN ?? "";
const preference = "putmancode.desktop.sendErrorReports.v1";
const knownMethods = new Set<string>(Object.values(WS_METHODS));
export const desktopErrorReportsAvailable = isElectron && dsn.length > 0;

export function desktopErrorReportsEnabled(): boolean {
  try {
    return desktopErrorReportsAvailable && localStorage.getItem(preference) === "true";
  } catch {
    return false;
  }
}

export function setDesktopErrorReportsEnabled(enabled: boolean) {
  localStorage.setItem(preference, String(enabled));
}

let windowStart = 0;
let sent = 0;

function capture(event: ErrorReportEvent) {
  if (!desktopErrorReportsEnabled()) return;
  const now = Date.now();
  if (now - windowStart >= 60_000 || now < windowStart) {
    windowStart = now;
    sent = 0;
  }
  if (sent >= 20) return;
  sent++;
  void sendErrorReport(dsn, import.meta.env.APP_VERSION || "dev", event).catch(() => {});
}

export function reportSlowDesktopRequest(method: string, thresholdMs: number) {
  capture({ type: "SlowRpc", method: knownMethods.has(method) ? method : "unknown", thresholdMs });
}

export async function sendDesktopTestReport() {
  if (!desktopErrorReportsEnabled()) throw new Error("Desktop error reporting is disabled");
  await sendErrorReport(dsn, import.meta.env.APP_VERSION || "dev", { type: "IntegrationCheck" });
}

export function reportDesktopRenderFailure() {
  capture({ type: "ReactRenderError" });
}

export function startDesktopErrorReports() {
  if (!desktopErrorReportsAvailable) return;
  window.addEventListener("error", (event) => {
    // Keep only an app bundle position. A URL can otherwise contain a path or access token.
    const file = URL.parse(event.filename || "");
    const asset =
      file && file.protocol === window.location.protocol && file.host === window.location.host
        ? /^\/assets\/([A-Za-z0-9_-]+-[A-Za-z0-9_-]{8})\.js$/.exec(file.pathname)
        : null;
    capture(
      asset
        ? { type: "RendererError", location: `${asset[1]}.js:${event.lineno}:${event.colno}` }
        : { type: "RendererError" },
    );
  });
  window.addEventListener("unhandledrejection", () => capture({ type: "UnhandledRejection" }));
}
