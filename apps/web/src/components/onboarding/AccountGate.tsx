import { useGT } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";

import { restorePutmanPlus, usePutmanPlusStatus } from "../../account/putmanPlus";
import { useClientSettingsHydrationStatus } from "../../hooks/useSettings";
import { AccountSignIn } from "../settings/PutmanPlusSection";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";

/** Dev builds skip it, so scenarios and worktrees run without a real account. */
const ACCOUNT_REQUIRED = !import.meta.env.DEV;

/**
 * Stoke opens only with a Stoke account. The session is read from this device, so a signed-in
 * person gets in offline. Agents run on the server either way.
 */
export function AccountGate({
  required = ACCOUNT_REQUIRED,
  children,
}: {
  readonly required?: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const status = usePutmanPlusStatus();
  const hydration = useClientSettingsHydrationStatus();
  const signedOut = status.state === "signedOut";
  const restoring = status.state === "signedOut" && status.restoring === true;
  // Signing in on this page can show a recovery key that is never shown again, so the page stays
  // until they continue.
  const [finishing, setFinishing] = useState(false);
  if (signedOut && !restoring && !finishing) setFinishing(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the saved session again once a failed settings read was retried
  useEffect(() => {
    if (hydration === "ready" && restoring) restorePutmanPlus();
  }, [hydration, restoring]);

  if (!required) return children;
  // The app's own recovery screen handles settings that can't be read.
  if (restoring) return hydration === "failed" || hydration === "retrying" ? children : null;
  if (!signedOut && !finishing) return children;
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Sign in to Stoke`}
        description={gt`Stoke needs a free Stoke account. Your agents keep running on your computers while you're signed out.`}
      />
      <div className="mt-5">
        <AccountSignIn onDone={() => setFinishing(false)} />
      </div>
    </StandalonePage>
  );
}
