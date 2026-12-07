import type { ConnectionTarget } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";

import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";

export const HOST_RESOURCES_REFRESH_MS = 15_000;

export function savedEnvironmentSettingsTargetId(environmentId: EnvironmentId): string {
  return `environment-${environmentId}`;
}

/**
 * Saved environments have their own row under Environments. The servers this app runs sit under
 * "This app" on desktop; in a browser the serving environment is managed from Sharing & access.
 */
export function serverStatusSettingsLink(
  environment: {
    readonly environmentId: EnvironmentId;
    readonly entry: { readonly target: ConnectionTarget };
  },
  hasDesktopBridge: boolean,
):
  | { readonly to: "/settings/connections"; readonly hash: string }
  | { readonly to: "/settings/access"; readonly machine: EnvironmentId } {
  const { target } = environment.entry;
  if (target._tag === "PrimaryConnectionTarget" || isDesktopLocalConnectionTarget(target)) {
    return hasDesktopBridge
      ? { to: "/settings/connections", hash: "this-app" }
      : { to: "/settings/access", machine: environment.environmentId };
  }
  return {
    to: "/settings/connections",
    hash: savedEnvironmentSettingsTargetId(environment.environmentId),
  };
}
