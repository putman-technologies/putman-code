import type { StokePlusPlan } from "@t3tools/contracts";
import { readLocalApi } from "../localApi";
import { putmanPlus } from "./putmanPlus";

const open = async (url: string) => {
  const api = readLocalApi();
  if (!api) throw new Error("No browser is available.");
  await api.shell.openExternal(url);
};

/** Stripe's pages open in the person's own browser, where their saved cards are. */
export const openCheckout = async () => open(await putmanPlus().checkoutUrl());
export const openBillingPortal = async () => open(await putmanPlus().billingPortalUrl());
export const readPlan = (server?: string): Promise<StokePlusPlan> => putmanPlus().plan(server);
