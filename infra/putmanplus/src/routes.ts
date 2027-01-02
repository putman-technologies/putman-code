import { PutmanPlusDeviceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isDeviceId = Schema.is(PutmanPlusDeviceId);
// Chat backups are stored under a SHA-256 of their synced id, so the cloud never sees thread ids.
const isBlobId = (value: string) => /^[a-f0-9]{64}$/.test(value);

export type Route =
  | { readonly _tag: "Pull" }
  | { readonly _tag: "Push" }
  | { readonly _tag: "GetKeys" }
  | { readonly _tag: "PutKeys" }
  | { readonly _tag: "ListDevices" }
  | { readonly _tag: "PutDevice"; readonly id: string }
  | { readonly _tag: "ForgetDevice"; readonly id: string }
  | { readonly _tag: "SignOutEverywhere" }
  | { readonly _tag: "DeleteAccount" }
  | { readonly _tag: "GetPlan" }
  | { readonly _tag: "Checkout" }
  | { readonly _tag: "BillingPortal" }
  | { readonly _tag: "PutChat"; readonly id: string }
  | { readonly _tag: "GetChat"; readonly id: string }
  | { readonly _tag: "DeleteChat"; readonly id: string };

/** Matches the whole path, so a longer path never reaches a shorter route's handler. */
export function matchRoute(method: string, pathname: string): Route | null {
  const [, version, resource, id, ...rest] = pathname.split("/");
  if (version !== "v1" || rest.length > 0) return null;
  if (id === undefined) {
    switch (`${method} ${resource}`) {
      case "GET items":
        return { _tag: "Pull" };
      case "POST items":
        return { _tag: "Push" };
      case "GET keys":
        return { _tag: "GetKeys" };
      case "PUT keys":
        return { _tag: "PutKeys" };
      case "GET devices":
        return { _tag: "ListDevices" };
      case "POST sign-out-everywhere":
        return { _tag: "SignOutEverywhere" };
      case "GET plan":
        return { _tag: "GetPlan" };
      case "POST checkout":
        return { _tag: "Checkout" };
      case "POST billing-portal":
        return { _tag: "BillingPortal" };
      case "DELETE account":
        return { _tag: "DeleteAccount" };
      default:
        return null;
    }
  }
  if (resource === "chats" && isBlobId(id)) {
    if (method === "PUT") return { _tag: "PutChat", id };
    if (method === "GET") return { _tag: "GetChat", id };
    if (method === "DELETE") return { _tag: "DeleteChat", id };
    return null;
  }
  if (resource !== "devices" || !isDeviceId(id)) return null;
  if (method === "PUT") return { _tag: "PutDevice", id };
  if (method === "DELETE") return { _tag: "ForgetDevice", id };
  return null;
}
