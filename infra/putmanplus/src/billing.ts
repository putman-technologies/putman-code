import type { StokePlusPlan } from "@t3tools/contracts";
import {
  STOKE_PLUS_PASS_AUDIENCE,
  STOKE_PLUS_PASS_ISSUER,
  STOKE_PLUS_PASS_TYP,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { importPKCS8, SignJWT } from "jose";

// Pinned, so a newer default on the Stripe account can't change the fields read here.
const STRIPE_VERSION = "2025-03-31.basil";
// The server checks a pass right after the owner's app fetches it.
const PASS_MINUTES = 10;

export class StripeError extends Schema.TaggedError<StripeError>()("StripeError", {
  status: Schema.Number,
  code: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}

export const StripeSubscriptions = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      status: Schema.String,
      cancel_at: Schema.NullOr(Schema.Number),
      items: Schema.Struct({
        data: Schema.Array(Schema.Struct({ price: Schema.Struct({ id: Schema.String }) })),
      }),
    }),
  ),
});
const StripeSessions = Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) });
const StripeId = Schema.Struct({ id: Schema.String });
const StripeUrl = Schema.Struct({ url: Schema.String });
const StripeFailure = Schema.Struct({
  error: Schema.Struct({ code: Schema.optionalKey(Schema.String) }),
});
const decodeFailure = Schema.decodeUnknownOption(StripeFailure);

export interface StripeConfig {
  readonly secretKey: string;
  readonly priceId: string;
  /** The billing portal configuration, so another product's default on the account is not used. */
  readonly portalId: string;
}

/** Stripe is the only record of who pays; the account's row keeps just the customer id. */
export function makeStripe(config: StripeConfig, http: typeof fetch = fetch) {
  const call = Effect.fn("Stripe.call")(function* <A>(
    schema: Schema.ConstraintDecoder<A>,
    method: "GET" | "POST" | "DELETE",
    path: string,
    params: Readonly<Record<string, string>> = {},
    idempotencyKey?: string,
  ) {
    const form = new URLSearchParams(params).toString();
    const { status, body } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await http(
          `https://api.stripe.com/v1/${path}${method === "GET" && form ? `?${form}` : ""}`,
          {
            method,
            signal,
            headers: {
              Authorization: `Bearer ${config.secretKey}`,
              "Stripe-Version": STRIPE_VERSION,
              "Content-Type": "application/x-www-form-urlencoded",
              ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
            },
            ...(method === "POST" ? { body: form } : {}),
          },
        );
        return { status: response.status, body: (await response.json()) as unknown };
      },
      catch: (cause) => new StripeError({ status: 0, cause }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: "8 seconds",
        orElse: () => Effect.fail(new StripeError({ status: 0, code: "timeout" })),
      }),
    );
    if (status >= 400) {
      const failure = decodeFailure(body);
      const code = failure._tag === "Some" ? failure.value.error.code : undefined;
      return yield* new StripeError({ status, ...(code ? { code } : {}) });
    }
    return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError((cause) => new StripeError({ status, cause })),
    );
  });

  return {
    createCustomer: (sub: string, email: string) =>
      call(
        StripeId,
        "POST",
        "customers",
        { email, "metadata[stokeAccount]": sub },
        `stoke-customer-${sub}`,
      ).pipe(Effect.map((customer) => customer.id)),
    subscriptions: (customer: string) =>
      call(StripeSubscriptions, "GET", "subscriptions", { customer, limit: "100" }).pipe(
        Effect.map((list) =>
          list.data.filter((subscription) =>
            subscription.items.data.some((item) => item.price.id === config.priceId),
          ),
        ),
      ),
    checkout: Effect.fn("Stripe.checkout")(function* (customer: string, returnUrl: string) {
      // An older page left open could otherwise be paid too, for two subscriptions.
      const open = yield* call(StripeSessions, "GET", "checkout/sessions", {
        customer,
        status: "open",
        limit: "100",
      });
      yield* Effect.forEach(open.data, (session) =>
        call(StripeId, "POST", `checkout/sessions/${session.id}/expire`),
      );
      return yield* call(StripeUrl, "POST", "checkout/sessions", {
        mode: "subscription",
        customer,
        "line_items[0][price]": config.priceId,
        "line_items[0][quantity]": "1",
        // Stripe works the tax out from the address the customer types here.
        "automatic_tax[enabled]": "true",
        "customer_update[address]": "auto",
        success_url: returnUrl,
        cancel_url: returnUrl,
      });
    }),
    portal: (customer: string, returnUrl: string) =>
      call(StripeUrl, "POST", "billing_portal/sessions", {
        customer,
        configuration: config.portalId,
        return_url: returnUrl,
      }),
    /** Cancels what the customer pays for at once. Repeating it is safe. */
    deleteCustomer: (customer: string) =>
      call(StripeId, "DELETE", `customers/${customer}`).pipe(
        Effect.asVoid,
        Effect.catchTags({
          StripeError: (error) => (error.status === 404 ? Effect.void : Effect.fail(error)),
        }),
      ),
  };
}

/**
 * Accounts made before billing began keep Stoke Plus for free. Without a start date billing is
 * off and everyone has it. A failed payment keeps the plan while Stripe retries the card.
 */
export function planOf(input: {
  readonly createdAt: number;
  readonly startsAt: number | undefined;
  readonly subscriptions: (typeof StripeSubscriptions.Type)["data"];
}): Omit<StokePlusPlan, "pass"> {
  if (input.startsAt === undefined || input.createdAt < input.startsAt)
    return { status: "included", endsAt: null };
  const active = input.subscriptions.filter(({ status }) =>
    ["active", "trialing"].includes(status),
  );
  const current =
    active.find(({ cancel_at }) => cancel_at === null) ??
    active[0] ??
    input.subscriptions.find(({ status }) => status === "past_due");
  if (!current) return { status: "none", endsAt: null };
  return {
    status: current.status === "past_due" ? "pastDue" : "active",
    endsAt: current.cancel_at === null ? null : current.cancel_at * 1000,
  };
}

/** Proof of the plan for one server, which checks it without calling this backend. */
export const signPass = (privateKeyPem: string, sub: string, server: string, now: number) =>
  Effect.promise(async () => {
    const key = await importPKCS8(privateKeyPem.replaceAll("\\n", "\n"), "EdDSA");
    const issuedAt = Math.floor(now / 1000);
    return new SignJWT({ server })
      .setProtectedHeader({ alg: "EdDSA", typ: STOKE_PLUS_PASS_TYP })
      .setIssuer(STOKE_PLUS_PASS_ISSUER)
      .setAudience(STOKE_PLUS_PASS_AUDIENCE)
      .setSubject(sub)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + PASS_MINUTES * 60)
      .sign(key);
  });
