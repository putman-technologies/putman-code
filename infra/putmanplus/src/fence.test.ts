import type { AttributeValue } from "@distilled.cloud/aws/dynamodb";
import type { PutmanPlusChange, PutmanPlusItem } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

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
      return operator === "=" ? current === expected : current <= expected;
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

  transact(update: Request, puts: readonly Request[]) {
    const ok =
      this.holds(update, this.get(update.Key!)) &&
      puts.every((put) => this.holds(put, this.get(put.Item!)));
    if (!ok) return false;
    this.rows.set(this.id(update.Key!), this.updated(update));
    for (const put of puts) this.rows.set(this.id(put.Item!), put.Item!);
    return true;
  }
}

const sub = "sub";
const meta = { pk: { S: Store.userKey(sub) }, sk: { S: Store.metaKey } };
const change: PutmanPlusChange = {
  collection: "setting",
  id: "theme",
  value: '"dark"',
  changedAt: 5,
};

function stores(table: Table, beforeCommit: () => Effect.Effect<void>) {
  const deletion: DeletionStore<never, never, never, never> = {
    fence: (user) => Effect.sync(() => void table.update(Store.deletionFence(user, 1_000))),
    listKeys: (user) =>
      Effect.sync(() => ({ keys: table.partition(Store.userKey(user)), next: undefined })),
    deleteKeys: (keys) => Effect.sync(() => keys.forEach((key) => table.delete(key))),
    deleteIdentity: () => Effect.void,
  };
  const push: PushStore<never> = {
    readAccount: () => Effect.sync(() => Store.readAccount(table.get(meta))),
    readStored: () => Effect.succeed(new Map<string, PutmanPlusItem>()),
    commit: (user, deviceId, counter, apply) =>
      beforeCommit().pipe(
        Effect.andThen(
          Effect.sync(() => {
            const { update, puts } = Store.pushTransaction(user, deviceId, counter, apply);
            return table.transact(update, puts);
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
              return deleteAccountData(deletion, sub);
            })
          : Effect.void,
      );
      expect(yield* pushChanges(push, sub, request)).toEqual({ _tag: "Deleted" });
      expect(table.keys()).toEqual([`USER#${sub}|META`]);
    }),
  );
});
