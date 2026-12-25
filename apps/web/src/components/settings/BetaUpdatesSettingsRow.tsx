import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { DesktopUpdateState } from "@t3tools/contracts";
import { isBetaVersion } from "@t3tools/shared/cliRelease";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { m } from "../../i18n/messages";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** The Stable track's beta switch, shown only by a desktop app that can offer betas. */
export function BetaUpdatesSettingsRow({
  updateState,
}: {
  readonly updateState: DesktopUpdateState | null;
}) {
  const searchableSetting = useSearchableSetting();
  const resolve = useMessages();
  // The value being saved, shown until the desktop app reports it back.
  const [pending, setPending] = useState<boolean | null>(null);

  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (
    !bridge ||
    typeof bridge.setBetaUpdates !== "function" ||
    !updateState?.enabled ||
    updateState.betaUpdates === undefined
  ) {
    return null;
  }

  const checked = pending ?? updateState.betaUpdates;
  const handleCheckedChange = (next: boolean) => {
    if (pending !== null) return;
    setPending(next);
    void bridge
      .setBetaUpdates(next)
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not change beta updates")),
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, m) ?? error.message)
                : m(msg("Something went wrong.")),
          }),
        );
      })
      .finally(() => setPending(null));
  };

  return (
    <SettingsRow
      {...searchableSetting("beta-updates")}
      description={
        !checked && isBetaVersion(updateState.currentVersion)
          ? resolve(
              msg("You're on a beta. You'll move to the next full release and get no more betas."),
            )
          : resolve(
              msg(
                "Try new versions of PutmanCode before they're released. Betas can have more bugs.",
              ),
            )
      }
      control={
        <Switch
          checked={checked}
          disabled={pending !== null}
          onCheckedChange={handleCheckedChange}
          aria-label={resolve(msg("Beta updates"))}
        />
      }
    />
  );
}
