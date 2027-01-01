import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { ensureLocalApi } from "~/localApi";

import { toastManager } from "../ui/toast";

/** Opens a link the server returned, such as a new issue or pull request, outside the app. */
export async function openPlaybookLink(url: string): Promise<void> {
  // Only the library host's own https pages come back here; anything else is not followed.
  if (!url.startsWith("https://")) return;
  try {
    await ensureLocalApi().shell.openExternal(url);
  } catch {
    toastManager.add({ type: "error", title: m(msg("Unable to open link.")) });
  }
}
