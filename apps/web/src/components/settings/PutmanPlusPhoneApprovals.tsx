import { useGT } from "gt-react";

import { answerPhoneApproval, usePhoneApprovals } from "../../account/putmanPlusServerLogins";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

/**
 * Asks this computer's user before a phone signed in to PutmanPlus gets onto their servers. One
 * prompt at a time; an answer on any computer closes it everywhere.
 */
export function PutmanPlusPhoneApprovalHost() {
  const gt = useGT();
  const { prompts } = usePhoneApprovals();
  const prompt = prompts[0];
  if (!prompt) return null;
  const time = new Date(prompt.requestedAt).toLocaleString();
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) answerPhoneApproval(prompt, "later");
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt`Allow a new phone to use your servers?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {gt`${{ device: prompt.deviceName }} signed in to your Stoke account and asked at ${{ time }}.`}
          </AlertDialogDescription>
          <div className="grid gap-2 text-left text-sm">
            <p>
              {gt`If you allow it, it gets its own sign-in to: ${{ servers: prompt.servers.join(", ") }}.`}
            </p>
            {prompt.keyChanged && (
              <p className="text-destructive">
                {gt`This uses the id of a phone you allowed before, but comes from a different install. It may not be that phone.`}
              </p>
            )}
            <p className="text-muted-foreground">
              {gt`Allow it only if you just signed in on this phone yourself. If you didn't, deny it and change your Stoke account password.`}
            </p>
            {!prompt.boxKey && (
              <p className="text-muted-foreground">
                {gt`This phone runs an older Stoke, so it asks again when you add a server.`}
              </p>
            )}
          </div>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="ghost" onClick={() => answerPhoneApproval(prompt, "later")}>
            {gt`Decide later`}
          </Button>
          <Button variant="destructive-outline" onClick={() => answerPhoneApproval(prompt, "deny")}>
            {gt`Deny`}
          </Button>
          <Button onClick={() => answerPhoneApproval(prompt, "allow")}>{gt`Allow`}</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
