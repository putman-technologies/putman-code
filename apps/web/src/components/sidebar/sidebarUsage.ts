import { isProviderAvailable } from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  type LimitAccount,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";

export function sidebarUsageWindows(accounts: readonly LimitAccount[], now: number) {
  // Ignore a reading after its reset. The provider's next snapshot supplies the new balance.
  const current = accounts.flatMap((account) => {
    if (account.driver !== "codex" && account.driver !== "claudeAgent") return [];
    const windows = account.limits.windows.filter((window) => {
      if (window.resetsAt && Date.parse(window.resetsAt) <= now) return false;
      return account.driver === "claudeAgent"
        ? window.kind === "weekly" && window.id === "seven_day"
        : window.kind === "session" || window.kind === "weekly" || window.kind === "monthly";
    });
    return windows.length ? [{ ...account, limits: { ...account.limits, windows } }] : [];
  });
  const pools = collectLimitPools(current, now);
  const codex = pools
    .find((pool) => pool.driver === "codex")
    ?.windows.toSorted((left, right) => left.remainingPercent - right.remainingPercent)[0];
  return { codex, claude: pools.find((pool) => pool.driver === "claudeAgent")?.windows[0] };
}

/**
 * A meter per provider set up on a connected environment or reported by a usage hub. None when
 * no such provider reports usage, so the bar never shows only placeholders.
 */
export function sidebarUsageMeters(presentations: LimitPresentations, now: number) {
  const accounts = collectLimitAccounts(presentations);
  const windows = sidebarUsageWindows(accounts, now);
  const configured = new Set<string>(accounts.map((account) => account.driver));
  for (const { serverConfig } of presentations.values()) {
    for (const provider of serverConfig?.providers ?? []) {
      if (
        provider.enabled &&
        provider.installed &&
        isProviderAvailable(provider) &&
        provider.auth.status !== "unauthenticated"
      ) {
        configured.add(provider.driver);
      }
    }
  }
  const meters = [
    { driver: "codex", label: "Codex", window: windows.codex },
    { driver: "claudeAgent", label: "Claude", window: windows.claude },
  ].filter((meter) => configured.has(meter.driver));
  return meters.some((meter) => meter.window !== undefined) ? meters : [];
}
