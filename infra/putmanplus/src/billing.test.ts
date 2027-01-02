import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeStripe, planOf } from "./billing.ts";

const startsAt = 1_000;
const subscription = (status: string, cancel_at: number | null = null) => ({
  status,
  cancel_at,
  items: { data: [{ price: { id: "price_plus" } }] },
});
const plan = (createdAt: number, subscriptions: ReturnType<typeof subscription>[] = []) =>
  planOf({ createdAt, startsAt, subscriptions });

describe("planOf", () => {
  it("keeps accounts from before billing free and asks later ones to pay", () => {
    expect(plan(999).status).toBe("included");
    expect(plan(1_000).status).toBe("none");
    expect(planOf({ createdAt: 2_000, startsAt: undefined, subscriptions: [] }).status).toBe(
      "included",
    );
  });

  it("keeps the plan while a card is retried, and drops it once the subscription ends", () => {
    expect(plan(2_000, [subscription("past_due")]).status).toBe("pastDue");
    expect(plan(2_000, [subscription("active", 50)])).toEqual({ status: "active", endsAt: 50_000 });
    for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired"])
      expect(plan(2_000, [subscription(status)]).status).toBe("none");
  });
});

it.effect("ignores what the customer pays for on the same Stripe account besides Stoke Plus", () =>
  Effect.gen(function* () {
    const other = {
      ...subscription("active"),
      items: { data: [{ price: { id: "price_other" } }] },
    };
    const stripe = makeStripe(
      { secretKey: "sk_test_x", priceId: "price_plus", portalId: "bpc_x" },
      async () => Response.json({ data: [other] }),
    );
    expect(yield* stripe.subscriptions("cus_x")).toEqual([]);
  }),
);
