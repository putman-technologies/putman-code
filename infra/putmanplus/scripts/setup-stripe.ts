// oxlint-disable effecttsgo/global-console effecttsgo/global-fetch -- A small maintainer script with no Effect runtime.
/**
 * Creates the Stoke Plus price and billing portal settings on a Stripe account, or finds the ones
 * it made before. Prints the ids the deploy needs. Run it once per account:
 * `STRIPE_SECRET_KEY=… node scripts/setup-stripe.ts`
 */
const key = process.env.STRIPE_SECRET_KEY;
if (!key) throw new Error("Set STRIPE_SECRET_KEY.");
if (key.includes("_live_") && !process.argv.includes("--live"))
  throw new Error("This is a live key. Pass --live to set up real payments.");

const LOOKUP_KEY = "stoke_plus_monthly";

async function stripe<T>(method: "GET" | "POST", path: string, params: Record<string, string>) {
  const form = new URLSearchParams(params).toString();
  const response = await fetch(
    `https://api.stripe.com/v1/${path}${method === "GET" ? `?${form}` : ""}`,
    {
      method,
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": "2025-03-31.basil" },
      ...(method === "POST" ? { body: new URLSearchParams(params) } : {}),
    },
  );
  const body = (await response.json()) as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(`Stripe ${method} ${path}: ${body.error?.message}`);
  return body;
}

interface Found {
  readonly id: string;
  readonly metadata?: Record<string, string>;
}
type List = { readonly data: readonly Found[] };

const prices = await stripe<List>("GET", "prices", { "lookup_keys[0]": LOOKUP_KEY });
const price =
  prices.data[0] ??
  (await stripe<Found>("POST", "prices", {
    currency: "usd",
    unit_amount: "1000",
    "recurring[interval]": "month",
    lookup_key: LOOKUP_KEY,
    tax_behavior: "exclusive",
    "product_data[name]": "Stoke Plus",
    // Software as a service, business use: decides where Stripe charges sales tax.
    "product_data[tax_code]": "txcd_10103001",
    "product_data[statement_descriptor]": "STOKE PLUS",
  }));

const portals = await stripe<List>("GET", "billing_portal/configurations", {
  active: "true",
  limit: "100",
});
const portal =
  portals.data.find(({ metadata }) => metadata?.product === "stoke-plus") ??
  (await stripe<Found>("POST", "billing_portal/configurations", {
    "metadata[product]": "stoke-plus",
    "business_profile[headline]": "Manage your Stoke Plus subscription",
    "business_profile[privacy_policy_url]": "https://putmantech.com/stoke/privacy",
    "features[invoice_history][enabled]": "true",
    "features[payment_method_update][enabled]": "true",
    "features[subscription_cancel][enabled]": "true",
    "features[subscription_cancel][mode]": "at_period_end",
  }));

console.log(`STRIPE_PRICE_ID=${price.id}`);
console.log(`STRIPE_PORTAL_ID=${portal.id}`);
