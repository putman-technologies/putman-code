import { MAX_TEAMMATES, type StokePlusPlan } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { openBillingPortal, openCheckout, readPlan } from "../../account/stokePlus";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

/** The account's plan, and the way to buy, change or cancel it. */
export function StokePlusRow() {
  const gt = useGT();
  const [plan, setPlan] = useState<StokePlusPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the plan lives in Stripe and changes in the browser; read it when the section opens and when the window comes back.
  useEffect(() => {
    let live = true;
    const load = () =>
      readPlan().then(
        (next) => {
          if (live) setPlan(next);
        },
        () => undefined,
      );
    void load();
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
    };
  }, []);
  if (!plan) return null;
  const ends = plan.endsAt === null ? null : new Date(plan.endsAt).toLocaleDateString();
  const description =
    plan.status === "included"
      ? gt`Free with your account. Add up to ${{ limit: MAX_TEAMMATES }} people to each of your servers.`
      : plan.status === "none"
        ? gt`Add up to ${{ limit: MAX_TEAMMATES }} people to each of your servers for $10 a month plus tax. Cancel any time.`
        : plan.status === "pastDue"
          ? gt`Your last payment failed. Update your card to keep Stoke Plus.`
          : ends
            ? gt`Canceled. You have it until ${{ date: ends }}, and people you added stay after that.`
            : gt`Active, $10 a month plus tax.`;
  const act = (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    action().then(
      () => setBusy(false),
      () => {
        setError(gt`Could not open the page. Check your connection and try again.`);
        setBusy(false);
      },
    );
  };
  return (
    <SettingsRow
      title={gt({ context: "product name" })`Stoke Plus`}
      description={description}
      status={
        error ? (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        ) : undefined
      }
      control={
        plan.status === "included" ? undefined : plan.status === "none" ? (
          <Button size="sm" disabled={busy} onClick={() => act(openCheckout)}>
            {gt`Get Stoke Plus`}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => act(openBillingPortal)}
          >
            {gt`Manage billing`}
          </Button>
        )
      }
    />
  );
}
