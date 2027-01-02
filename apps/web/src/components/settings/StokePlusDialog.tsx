import { MAX_TEAMMATES } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { openCheckout } from "../../account/stokePlus";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

/** What the owner needs before they can add someone: an account, then the plan. */
export type StokePlusNeed = "account" | "plan";

export function StokePlusDialog({
  need,
  onClose,
  onRetry,
}: {
  readonly need: StokePlusNeed | null;
  readonly onClose: () => void;
  /** Checks the plan again once they have paid in the browser. */
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const checkout = () => {
    setBusy(true);
    setError("");
    openCheckout().then(
      () => {
        setOpened(true);
        setBusy(false);
      },
      () => {
        setError(gt`Could not open checkout. Check your connection and try again.`);
        setBusy(false);
      },
    );
  };
  // Back to the buy button either way, for someone who left Stripe without paying.
  const close = () => {
    setOpened(false);
    setError("");
    onClose();
  };
  const retry = () => {
    setOpened(false);
    onRetry();
  };
  return (
    <Dialog open={need !== null} onOpenChange={(open) => !open && close()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {need === "account" ? gt`Sign in to add people` : gt`Add people with Stoke Plus`}
          </DialogTitle>
          <DialogDescription>
            {need === "account"
              ? gt`Adding people takes a Stoke account. It's free to make one.`
              : gt`Stoke Plus is $10 a month plus tax, and lets you add up to ${{ limit: MAX_TEAMMATES }} people to each of your servers. Cancel any time.`}
          </DialogDescription>
          {opened && need === "plan" ? (
            <p role="status" className="text-sm text-muted-foreground">
              {gt`Finish paying in your browser, then continue here.`}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </DialogHeader>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={close}>
            {gt`Cancel`}
          </Button>
          {need === "account" ? (
            <Button
              render={<Link to="/settings/general" hash="putmanplus" />}
              onClick={close}
            >{gt`Go to sign-in`}</Button>
          ) : opened ? (
            <Button onClick={retry}>{gt`Continue`}</Button>
          ) : (
            <Button disabled={busy} onClick={checkout}>
              {gt`Get Stoke Plus`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
