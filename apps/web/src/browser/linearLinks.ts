import { linearWorkspaceLinkUrl } from "@t3tools/shared/linearBoard";

let openInTasks: ((url: string) => void) | null = null;

/** The app shell registers how to show a Linear page in Tasks once its router exists. */
export function registerLinearLinkOpener(open: (url: string) => void): void {
  openInTasks = open;
}

/**
 * Opens a Linear workspace link in the Tasks page. In a system browser Linear hands the link to
 * its desktop app instead of showing it.
 */
export function openLinearLinkInApp(url: string): boolean {
  const target = linearWorkspaceLinkUrl(url);
  if (target === null || openInTasks === null) return false;
  openInTasks(target);
  return true;
}
