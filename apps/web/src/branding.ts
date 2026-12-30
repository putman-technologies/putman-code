import type { DesktopAppBranding } from "@t3tools/contracts";
import { formatAppDisplayName, resolveWebAppStageLabel } from "./branding.logic";

function readInjectedDesktopAppBranding(): DesktopAppBranding | null {
  if (typeof window === "undefined") {
    return null;
  }

  return window.desktopBridge?.getAppBranding() ?? null;
}

const injectedDesktopAppBranding = readInjectedDesktopAppBranding();
const hostedAppChannel = import.meta.env.VITE_HOSTED_APP_CHANNEL?.trim().toLowerCase();

export const HOSTED_APP_CHANNEL =
  hostedAppChannel === "latest" || hostedAppChannel === "nightly" ? hostedAppChannel : null;
export const APP_BASE_NAME = injectedDesktopAppBranding?.baseName ?? "Stoke";
export const APP_STAGE_LABEL =
  injectedDesktopAppBranding?.stageLabel ??
  resolveWebAppStageLabel({
    hostedAppChannel: HOSTED_APP_CHANNEL,
    development: import.meta.env.DEV,
  });
export const APP_DISPLAY_NAME =
  injectedDesktopAppBranding?.displayName ??
  formatAppDisplayName({ baseName: APP_BASE_NAME, stageLabel: APP_STAGE_LABEL });
export const APP_VERSION = import.meta.env.APP_VERSION || "0.0.0";
export const DESKTOP_DOWNLOAD_URL = "https://github.com/putman-technologies/putman-code/releases";
export const LINUX_SERVER_INSTALL_URL =
  "https://github.com/putman-technologies/putman-code/blob/main/docs/user/install.md#on-a-linux-server";
// Stoke's site, which links to the phone app.
export const MOBILE_APP_URL = "https://putmantech.com/stoke";
