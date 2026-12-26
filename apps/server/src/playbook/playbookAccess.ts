import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  type AuthEnvironmentScope,
  type PlaybookAccess,
  type PlaybookConfig,
} from "@t3tools/contracts";

export interface PlaybookCaller {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}

/** Holds what configuring the library and deciding who reads it take. */
export const isPlaybookAdmin = (caller: PlaybookCaller): boolean =>
  caller.scopes.includes(AuthSettingsWriteScope) && caller.scopes.includes(AuthAccessWriteScope);

/**
 * The library's own rules on top of each RPC's scope. Null when the caller may not see it,
 * whether or not a library is configured, so the answer reveals nothing about one.
 */
export function playbookAccess(
  caller: PlaybookCaller,
  config: PlaybookConfig,
): PlaybookAccess | null {
  const admin = isPlaybookAdmin(caller);
  if (!admin) {
    if (config.repository === null) return null;
    if (!caller.scopes.includes(AuthOrchestrationReadScope)) return null;
    if (config.accessPolicy === "admins") return null;
    if (
      config.accessPolicy === "selected" &&
      !config.allowedSessionIds.some((sessionId) => sessionId === caller.sessionId)
    ) {
      return null;
    }
  }
  const canRun = caller.scopes.includes(AuthOrchestrationOperateScope);
  return {
    admin,
    canRun,
    canRunDrafts: canRun && (admin || config.allowDraftRuns),
    canPropose: admin && caller.scopes.includes(AuthSourceControlWriteScope),
  };
}

/**
 * Whose favorites and history a session reads and writes. Administrators are the environment's
 * owner on each of their devices and share one record; every other session keeps its own.
 */
export const playbookPrincipal = (caller: PlaybookCaller): string =>
  isPlaybookAdmin(caller) ? "owner" : `session:${caller.sessionId}`;

/** Hosts whose API the GitHub driver knows; anything else would point the server elsewhere. */
export const isAllowedPlaybookHost = (host: string): boolean =>
  host === "github.com" || /^[a-z0-9-]+\.ghe\.com$/.test(host);
