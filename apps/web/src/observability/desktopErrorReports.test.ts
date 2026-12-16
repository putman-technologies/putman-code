import { expect, it, vi } from "@effect/vitest";
import { WS_METHODS } from "@t3tools/contracts";

it("reports a timed-out desktop operation once, excludes its display label, and honors opt-out", async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const storage = new Map<string, string>();
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("window", { desktopBridge: {} });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("VITE_PUTMANCODE_ERROR_DSN", "https://TEST@errors.putmantech.com/1");
  try {
    const { setDesktopErrorReportsEnabled, reportSlowDesktopRequest } =
      await import("./desktopErrorReports");
    const { trackRpcRequestSent, acknowledgeRpcRequest } =
      await import("../rpc/requestLatencyState");
    const method = WS_METHODS.vcsRefreshStatus;
    reportSlowDesktopRequest(method, 15_000);
    expect(fetch).not.toHaveBeenCalled();
    setDesktopErrorReportsEnabled(true);
    trackRpcRequestSent("private-request-id", method, "secret hostname");
    vi.advanceTimersByTime(119_999);
    expect(fetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    acknowledgeRpcRequest("private-request-id");
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0]!;
    expect(url.href).toBe(
      "https://errors.putmantech.com/api/1/envelope/?sentry_key=TEST&sentry_version=7",
    );
    expect(options.headers).toEqual({ "Content-Type": "application/x-sentry-envelope" });
    expect(options.credentials).toBe("omit");
    expect(options.referrerPolicy).toBe("no-referrer");
    const report = JSON.parse(options.body.trim().split("\n")[2]);
    expect(report.tags).toEqual({ surface: "desktop", operation: method, threshold_ms: "120000" });
    expect(options.body).not.toMatch(/private-request-id|secret hostname/);
    reportSlowDesktopRequest("secret-method-or-host", 15_000);
    expect(fetch.mock.calls[1]![1].body).not.toContain("secret-method-or-host");
    setDesktopErrorReportsEnabled(false);
    reportSlowDesktopRequest(method, 15_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

it.each([
  "http://TEST@errors.putmantech.com/1",
  "https://TEST@s1.test.betterstackdata.com/1",
  "https://TEST@sub.errors.putmantech.com/1",
  "https://TEST@errors.putmantech.com.example.test/1",
  "https://errors.putmantech.com/1",
  "https://TEST:secret@errors.putmantech.com/1",
  "https://TEST@errors.putmantech.com:8443/1",
  "https://TEST@errors.putmantech.com/",
  "https://TEST@errors.putmantech.com/project",
  "https://TEST@errors.putmantech.com/1/extra",
  "https://TEST@errors.putmantech.com/1?token=secret",
])("refuses to send a report to %s", async (dsn) => {
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetch);
  try {
    const { sendErrorReport } = await import("./errorReportEnvelope");
    await expect(sendErrorReport(dsn, "1.0.0", { type: "IntegrationCheck" })).rejects.toThrow(
      "Invalid error report address",
    );
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
