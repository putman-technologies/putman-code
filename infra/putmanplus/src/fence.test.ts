import type { AttributeValue } from "@distilled.cloud/aws/dynamodb";
import type { PutmanPlusChange, PutmanPlusItem } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { deleteAccountData, type DeletionStore } from "./deletion.ts";
import { pushChanges, type PushStore } from "./push.ts";
import * as Store from "./store.ts";

type Values = Readonly<Record<string, AttributeValue>>;
type Request = {
  readonly Key?: Store.Row;
  readonly Item?: Store.Row;
  readonly UpdateExpression?: string;
  readonly ConditionExpression?: string;
  readonly ExpressionAttributeNames?: Readonly<Record<string, string>>;
  readonly ExpressionAttributeValues?: Values;
};

const scalar = (value: AttributeValue | undefined) =>
  value && "N" in value ? Number(value.N) : value && "S" in value ? value.S : undefined;

/**
 * Just enough of DynamoDB to run this backend's own requests: the condition and update
 * expressions it writes, and all-or-nothing transactions.
 */
class Table {
  private readonly rows = new Map<string, Store.Row>();
  private id = (key: Store.Row) => `${scalar(key["pk"])}|${scalar(key["sk"])}`;

  keys = () => [...this.rows.keys()].sort();
  get = (key: Store.Row) => this.rows.get(this.id(key));
  partition = (pk: string) => [...this.rows.values()].filter((row) => scalar(row["pk"]) === pk);
  delete = (key: Store.Row) => this.rows.delete(this.id(key));

  private holds(request: Request, row: Store.Row | undefined) {
    const expression = request.ConditionExpression;
    if (!expression) return true;
    const name = (token: string) => request.ExpressionAttributeNames?.[token] ?? token;
    const value = (token: string) => scalar(request.ExpressionAttributeValues?.[token]);
    const term = (text: string) => {
      const missing = /^attribute_not_exists\((.+)\)$/.exec(text);
      if (missing) return row?.[name(missing[1]!)] === undefined;
      const [left, operator, right] = text.split(" ");
      const current = scalar(row?.[name(left!)]);
      const expected = value(right!);
      if (current === undefined || expected === undefined) return false;
      if (operator === "=") return current === expected;
      return operator === "<" ? current < expected : current <= expected;
    };
    return expression
      .split(" OR ")
      .some((either) => either.split(" AND ").every((part) => term(part.trim())));
  }

  private updated(request: Request) {
    const row: Record<string, AttributeValue | undefined> = { ...this.get(request.Key!) };
    Object.assign(row, request.Key);
    const assignments = /(#?\w+) = (?:if_not_exists\((\w+), (:\w+)\)|(:\w+))/g;
    for (const [, target, keep, fallback, plain] of request.UpdateExpression!.matchAll(
      assignments,
    )) {
      const attribute = request.ExpressionAttributeNames?.[target!] ?? target!;
      const next =
        keep && row[keep] !== undefined
          ? row[keep]
          : request.ExpressionAttributeValues?.[(fallback ?? plain)!];
      row[attribute] = next;
    }
    return row;
  }

  update(request: Request) {
    if (!this.holds(request, this.get(request.Key!))) return false;
    this.rows.set(this.id(request.Key!), this.updated(request));
    return true;
  }

  /** All or nothing, with DynamoDB's per-item cancellation reasons. */
  transact(
    items: ReadonlyArray<{ readonly kind: "check" | "update" | "put"; readonly request: Request }>,
  ) {
    const reasons = items.map(({ kind, request }) =>
      this.holds(request, this.get(kind === "put" ? request.Item! : request.Key!))
        ? { Code: "None" }
        : { Code: "ConditionalCheckFailed" },
    );
    if (reasons.some((reason) => reason.Code !== "None")) return { ok: false, reasons };
    for (const { kind, request } of items) {
      if (kind === "update") this.rows.set(this.id(request.Key!), this.updated(request));
      if (kind === "put") this.rows.set(this.id(request.Item!), request.Item!);
    }
    return { ok: true, reasons };
  }
}

class Boom extends Schema.TaggedError<Boom>()("Boom", {}) {}

const sub = "sub";
const meta = { pk: { S: Store.userKey(sub) }, sk: { S: Store.metaKey } };
const change: PutmanPlusChange = {
  collection: "setting",
  id: "theme",
  value: '"dark"',
  changedAt: 5,
};

function stores(
  table: Table,
  beforeCommit: () => Effect.Effect<void>,
  identity: Effect.Effect<void, Boom> = Effect.void,
) {
  const deletion: DeletionStore<never, never, never, Boom, never> = {
    fence: (user) => Effect.sync(() => void table.update(Store.deletionFence(user, 1_000))),
    listKeys: (user) =>
      Effect.sync(() => ({ keys: table.partition(Store.userKey(user)), next: undefined })),
    deleteKeys: (keys) => Effect.sync(() => keys.forEach((key) => table.delete(key))),
    deleteIdentity: () => identity,
    release: (user) => Effect.sync(() => void table.update(Store.deletionRelease(user, 2_000))),
  };
  const push: PushStore<never> = {
    readAccount: () => Effect.sync(() => Store.readAccount(table.get(meta))),
    readStored: () => Effect.succeed(new Map<string, PutmanPlusItem>()),
    commit: (user, deviceId, counter, apply) =>
      beforeCommit().pipe(
        Effect.andThen(
          Effect.sync(() => {
            const { update, puts } = Store.pushTransaction(user, deviceId, counter, apply);
            return table.transact([
              { kind: "update", request: update },
              ...puts.map((put) => ({ kind: "put" as const, request: put })),
            ]).ok;
          }),
        ),
      ),
  };
  return { deletion, push };
}

const request = { deviceId: "device-aaaaaaaa", changes: [change] };

describe("deletion fence", () => {
  it.effect("lets a push commit when no deletion is running", () =>
    Effect.gen(function* () {
      const table = new Table();
      const { push } = stores(table, () => Effect.void);
      expect((yield* pushChanges(push, sub, request))._tag).toBe("Pushed");
      expect(table.keys()).toEqual([`USER#${sub}|ITEM#setting#theme`, `USER#${sub}|META`]);
    }),
  );

  it.effect("leaves no row from a push that was authorized before deletion started", () =>
    Effect.gen(function* () {
      const table = new Table();
      let paused = true;
      const { push, deletion } = stores(table, () =>
        // The push has passed authorization and read its state; deletion runs before it commits.
        paused
          ? Effect.suspend(() => {
              paused = false;
              return deleteAccountData(deletion, sub).pipe(Effect.orDie);
            })
          : Effect.void,
      );
      expect(yield* pushChanges(push, sub, request)).toEqual({ _tag: "Deleted" });
      expect(table.keys()).toEqual([`USER#${sub}|META`]);
    }),
  );

  it.effect("refuses a fenced write once deletion has started, and says why", () =>
    Effect.gen(function* () {
      const table = new Table();
      const device = Store.deviceRow(sub, {
        id: "device-aaaaaaaa",
        name: "Laptop",
        platform: "desktop",
        lastSeenAt: 1,
      });
      const write = (put: Request) => {
        const { check, put: row } = Store.fencedPutTransaction(sub, put as { Item: Store.Row });
        const result = table.transact([
          { kind: "check", request: check },
          { kind: "put", request: row },
        ]);
        return result.ok ? "written" : Store.fencedPutOutcome(result.reasons);
      };
      expect(write({ Item: device })).toBe("written");
      // A keys row whose own revision check fails is a condition failure, not the fence.
      expect(
        write({
          Item: Store.keysRow(sub, {} as never, 2),
          ConditionExpression: "revision = :revision",
          ExpressionAttributeValues: { ":revision": { N: "5" } },
        }),
      ).toBe("condition");
      table.update(Store.deletionFence(sub, 1_000));
      table.delete(device);
      expect(write({ Item: device })).toBe("deleted");
      expect(table.get(device)).toBeUndefined();
      expect(Store.fencedPutOutcome([{ Code: "None" }, { Code: "TransactionConflict" }])).toBe(
        "conflict",
      );
    }),
  );

  it.effect("keeps the account closed until the sign-in is deleted", () =>
    Effect.gen(function* () {
      const table = new Table();
      expect((yield* pushChanges(stores(table, () => Effect.void).push, sub, request))._tag).toBe(
        "Pushed",
      );
      // Deletion stops before the sign-in is removed: the fence must not be set to expire.
      const interrupted = stores(table, () => Effect.void, Effect.fail(new Boom()));
      expect(Exit.isFailure(yield* Effect.exit(deleteAccountData(interrupted.deletion, sub)))).toBe(
        true,
      );
      expect(table.get(meta)?.["deletedAt"]).toBeDefined();
      expect(table.get(meta)?.["expiresAt"]).toBeUndefined();

      const retried = stores(table, () => Effect.void);
      yield* deleteAccountData(retried.deletion, sub);
      expect(table.get(meta)?.["expiresAt"]).toEqual({
        N: String(2_000 + Store.deletionFenceSeconds),
      });
      expect(table.keys()).toEqual([`USER#${sub}|META`]);
    }),
  );

  it("never moves the sign-out cutoff backwards", () => {
    const table = new Table();
    expect(table.update(Store.signOutCutoff(sub, 102))).toBe(true);
    // An earlier request that finishes late must not reopen second 101.
    expect(table.update(Store.signOutCutoff(sub, 100))).toBe(false);
    expect(table.get(meta)?.["signedOutAt"]).toEqual({ N: "102" });
    expect(table.update(Store.signOutCutoff(sub, 105))).toBe(true);
    expect(table.get(meta)?.["signedOutAt"]).toEqual({ N: "105" });
  });
});
