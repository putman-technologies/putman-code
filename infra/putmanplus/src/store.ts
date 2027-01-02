import type {
  PutmanPlusChange,
  PutmanPlusDevice,
  PutmanPlusItem,
  PutmanPlusKeyEnvelope,
} from "@t3tools/contracts";
import type { AttributeValue } from "@distilled.cloud/aws/dynamodb";

/**
 * One table, partitioned by user. `seq` exists only on synced items, so the
 * `bySeq` local index lists exactly the changes a device has not pulled yet.
 */
export const userKey = (sub: string) => `USER#${sub}`;
export const metaKey = "META";
export const keysKey = "KEYS";
export const billingKey = "BILLING";
export const itemKey = (change: Pick<PutmanPlusChange, "collection" | "id">) =>
  `ITEM#${change.collection}#${change.id}`;
export const deviceKey = (id: string) => `DEVICE#${id}`;
export const connectionKey = (id: string) => `CONN#${id}`;
export const connectionTtlSeconds = 2 * 60 * 60 + 10 * 60;

export type Row = Record<string, AttributeValue | undefined>;

const s = (value: string): AttributeValue => ({ S: value });
const n = (value: number): AttributeValue => ({ N: String(value) });
const str = (row: Row, key: string) => {
  const value = row[key];
  return value && "S" in value && typeof value.S === "string" ? value.S : undefined;
};
const num = (row: Row, key: string) => {
  const value = row[key];
  return value && "N" in value && typeof value.N === "string" ? Number(value.N) : undefined;
};

export function itemRow(sub: string, deviceId: string, change: PutmanPlusChange, seq: number): Row {
  return {
    pk: s(userKey(sub)),
    sk: s(itemKey(change)),
    collection: s(change.collection),
    id: s(change.id),
    changedAt: n(change.changedAt),
    seq: n(seq),
    deviceId: s(deviceId),
    ...(change.value === null ? {} : { value: s(change.value) }),
  };
}

export function readItem(row: Row): PutmanPlusItem {
  return {
    collection: str(row, "collection") as PutmanPlusItem["collection"],
    id: str(row, "id") ?? "",
    value: str(row, "value") ?? null,
    changedAt: num(row, "changedAt") ?? 0,
    seq: num(row, "seq") ?? 0,
    deviceId: str(row, "deviceId") ?? "",
  };
}

export function deviceRow(sub: string, device: PutmanPlusDevice): Row {
  return {
    pk: s(userKey(sub)),
    sk: s(deviceKey(device.id)),
    name: s(device.name),
    platform: s(device.platform),
    lastSeenAt: n(device.lastSeenAt),
  };
}

export function readDevice(row: Row): PutmanPlusDevice {
  return {
    id: (str(row, "sk") ?? "").slice("DEVICE#".length),
    name: str(row, "name") ?? "",
    platform: str(row, "platform") as PutmanPlusDevice["platform"],
    lastSeenAt: num(row, "lastSeenAt") ?? 0,
  };
}

export const keysRow = (sub: string, envelope: PutmanPlusKeyEnvelope, revision: number): Row => ({
  pk: s(userKey(sub)),
  sk: s(keysKey),
  envelope: s(JSON.stringify(envelope)),
  revision: n(revision),
});

export const readKeys = (row: Row | undefined) => ({
  envelope: row ? (JSON.parse(str(row, "envelope") ?? "null") as unknown) : null,
  revision: row ? (num(row, "revision") ?? 0) : 0,
});

export const billingRow = (sub: string, customerId: string): Row => ({
  pk: s(userKey(sub)),
  sk: s(billingKey),
  customerId: s(customerId),
});
export const readCustomerId = (row: Row | undefined) => (row ? str(row, "customerId") : undefined);

/**
 * The META row holds the push counter and two fences. `signedOutAt` rejects access tokens
 * minted before "sign out everywhere"; `deletedAt` blocks every write once account deletion
 * starts and expires with the last access token that could still be in use.
 */
export const readAccount = (row: Row | undefined) => ({
  counter: row ? (num(row, "counter") ?? 0) : 0,
  signedOutAt: row ? (num(row, "signedOutAt") ?? 0) : 0,
  deleted: row !== undefined && num(row, "deletedAt") !== undefined,
});
/**
 * Whether a verified access token may still act on the account. `iat` has one-second
 * resolution, so a token minted in the same second as "sign out everywhere" counts as revoked;
 * a device that signed in again that second gets a 401 and succeeds after refreshing.
 */
export const acceptsToken = (
  account: ReturnType<typeof readAccount>,
  issuedAt: number,
  duringDeletion = false,
) => issuedAt > account.signedOutAt && (!account.deleted || duringDeletion);

// Longer than an access token lives (60 minutes) plus clock skew.
export const deletionFenceSeconds = 2 * 60 * 60;
const meta = (sub: string) => ({ pk: s(userKey(sub)), sk: s(metaKey) });

/**
 * Starts account deletion. Every write checks this mark in its own transaction. It has no
 * expiry yet: an interrupted deletion must keep the account closed while its sign-in exists.
 */
export const deletionFence = (sub: string, now: number) => ({
  Key: meta(sub),
  UpdateExpression: "SET deletedAt = if_not_exists(deletedAt, :now)",
  ExpressionAttributeValues: { ":now": n(now) },
});

/**
 * Moves the "sign out everywhere" cutoff forward, never back, so a request that finishes late
 * can't reopen tokens a later sign-out already closed.
 */
export const signOutCutoff = (sub: string, now: number) => ({
  Key: meta(sub),
  UpdateExpression: "SET signedOutAt = :now",
  ConditionExpression: "attribute_not_exists(signedOutAt) OR signedOutAt < :now",
  ExpressionAttributeValues: { ":now": n(now) },
});

/** Once the sign-in is deleted, the fence only has to outlive the tokens still in use. */
export const deletionRelease = (sub: string, now: number) => ({
  Key: meta(sub),
  UpdateExpression: "SET expiresAt = :expires",
  ExpressionAttributeValues: { ":expires": n(now + deletionFenceSeconds) },
});

/** A single-row write that lands only while the account isn't being deleted. */
export const fencedPutTransaction = <Put extends { readonly Item: Row }>(
  sub: string,
  put: Put,
) => ({
  check: { Key: meta(sub), ConditionExpression: "attribute_not_exists(deletedAt)" },
  put,
});

/**
 * Why a fenced put's transaction was canceled, from DynamoDB's per-item reasons: the fence, the
 * put's own condition, or a conflict with another write to the account that is worth retrying.
 */
export function fencedPutOutcome(reasons: ReadonlyArray<{ readonly Code?: string }> | undefined) {
  if (reasons?.[0]?.Code === "ConditionalCheckFailed") return "deleted";
  if (reasons?.[1]?.Code === "ConditionalCheckFailed") return "condition";
  return "conflict";
}

/**
 * Writes `apply` as seq `counter + 1...` with the advanced counter. The counter guard serializes
 * a user's pushes, so seq order is commit order, and the fence check means nothing lands once
 * deletion has started, even from a push authorized before it.
 */
export function pushTransaction(
  sub: string,
  deviceId: string,
  counter: number,
  apply: readonly PutmanPlusChange[],
) {
  const update = {
    Key: meta(sub),
    UpdateExpression: "SET #counter = :next",
    ConditionExpression: `${
      counter === 0 ? "attribute_not_exists(#counter)" : "#counter = :counter"
    } AND attribute_not_exists(deletedAt)`,
    ExpressionAttributeNames: { "#counter": "counter" },
    ExpressionAttributeValues: {
      ":next": n(counter + apply.length),
      ...(counter === 0 ? {} : { ":counter": n(counter) }),
    },
  };
  const puts = apply.map((change, index) => ({
    Item: itemRow(sub, deviceId, change, counter + index + 1),
    ConditionExpression: "attribute_not_exists(changedAt) OR changedAt <= :changedAt",
    ExpressionAttributeValues: { ":changedAt": n(change.changedAt) },
  }));
  return { update, puts };
}

/**
 * A query is not a snapshot, so a push that commits while it runs can show up half applied.
 * Every change up to the counter read before the query is visible to it, so the cursor
 * never moves past that counter; later changes come again on the next pull.
 */
export function pullCursor(
  since: number,
  counter: number,
  lastSeq: number | undefined,
  more: boolean,
) {
  const settled = Math.max(since, counter);
  return more && lastSeq !== undefined ? Math.min(lastSeq, settled) : settled;
}

/**
 * Last writer wins by the time the user made the change, not arrival order, so
 * a device that was offline cannot overwrite newer edits when it reconnects.
 * Ties go to the incoming change so a retried push stays idempotent.
 */
export function planPush(
  changes: readonly PutmanPlusChange[],
  stored: ReadonlyMap<string, PutmanPlusItem>,
) {
  const latest = new Map<string, PutmanPlusChange>();
  for (const change of changes) {
    const key = itemKey(change);
    const prior = latest.get(key);
    if (!prior || change.changedAt >= prior.changedAt) latest.set(key, change);
  }
  const apply: PutmanPlusChange[] = [];
  const superseded: PutmanPlusItem[] = [];
  for (const [key, change] of latest) {
    const current = stored.get(key);
    if (current && current.changedAt > change.changedAt) superseded.push(current);
    else apply.push(change);
  }
  return { apply, superseded };
}
