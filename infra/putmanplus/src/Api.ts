import * as AWS from "@alchemy.run/aws";
import {
  PUTMAN_PLUS_MAX_PULL_ITEMS,
  PutmanPlusDeviceId,
  PutmanPlusDeviceRegistration,
  PutmanPlusPushRequest,
  PutmanPlusPutKeysRequest,
  type PutmanPlusItem,
  type PutmanPlusNotice,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { bearer, makeTokenVerifier, Unauthorized } from "./auth.ts";
import { ChatBlobs, Data, SocketApi, SocketStage, Users, UsersClient } from "./resources.ts";
import * as Store from "./store.ts";

class HttpFailure extends Schema.TaggedError<HttpFailure>()("HttpFailure", {
  status: Schema.Number,
  message: Schema.String,
}) {}
const failure = (status: number, message: string) =>
  Effect.fail(new HttpFailure({ status, message }));

const decode = <A>(schema: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => new HttpFailure({ status: 400, message: "Invalid request body." })),
  );
const isDeviceId = Schema.is(PutmanPlusDeviceId);
// A function URL accepts at most 6 MB per request; this leaves room for JSON framing.
const MAX_CHAT_BLOB = 5_000_000;
const ChatUpload = Schema.Struct({
  data: Schema.String.check(Schema.isMaxLength(MAX_CHAT_BLOB)),
});
const isBlobId = (value: string | undefined): value is string =>
  value !== undefined && /^[a-f0-9]{64}$/.test(value);
const chatKey = (sub: string, blobId: string) => `users/${sub}/chats/${blobId}`;

export default class Api extends AWS.Lambda.Function<Api>()(
  "Api",
  {
    main: import.meta.url,
    architecture: "arm64",
    memorySize: 512,
    timeout: Duration.seconds(20),
    // Caps spend if a public sign-up is abused; legitimate sync traffic is tiny.
    reservedConcurrentExecutions: 50,
    functionUrl: {
      authType: "NONE",
      cors: {
        AllowOrigins: ["*"],
        AllowMethods: ["GET", "POST", "PUT", "DELETE"],
        AllowHeaders: ["authorization", "content-type"],
        MaxAge: 86400,
      },
    },
  },
  Effect.gen(function* () {
    const table = yield* Data;
    const pool = yield* Users;
    const appClient = yield* UsersClient;
    const sockets = yield* SocketApi;
    const stage = yield* SocketStage;
    const getItem = yield* AWS.DynamoDB.GetItem(table);
    const putItem = yield* AWS.DynamoDB.PutItem(table);
    const deleteItem = yield* AWS.DynamoDB.DeleteItem(table);
    const query = yield* AWS.DynamoDB.Query(table);
    const batchGetItem = yield* AWS.DynamoDB.BatchGetItem(table);
    const batchWriteItem = yield* AWS.DynamoDB.BatchWriteItem(table);
    const transactWriteItems = yield* AWS.DynamoDB.TransactWriteItems(table);
    const tableName = yield* table.tableName;
    const admin = yield* AWS.Cognito.UserPoolAdmin(pool);
    const blobs = yield* ChatBlobs;
    const putObject = yield* AWS.S3.PutObject(blobs);
    const getObject = yield* AWS.S3.GetObject(blobs);
    const deleteObject = yield* AWS.S3.DeleteObject(blobs);
    const listObjects = yield* AWS.S3.ListObjectsV2(blobs);
    const deleteObjects = yield* AWS.S3.DeleteObjects(blobs);
    const connections = yield* AWS.ApiGatewayV2.ManageConnections(stage);
    const userPoolId = yield* pool.userPoolId;
    const clientId = yield* appClient.clientId;

    let verifier: ReturnType<typeof makeTokenVerifier> | undefined;
    const verify = Effect.fn("PutmanPlus.verify")(function* (token: string | undefined) {
      if (!token) return yield* new Unauthorized();
      verifier ??= makeTokenVerifier(
        yield* Config.String("AWS_REGION"),
        yield* userPoolId,
        yield* clientId,
      );
      return yield* verifier(token);
    });

    const S = (value: string) => ({ S: value });
    const N = (value: number) => ({ N: String(value) });
    const userPk = (sub: string) => ({ pk: S(Store.userKey(sub)) });

    const listRows = Effect.fn("PutmanPlus.listRows")(function* (sub: string, prefix?: string) {
      const all = [];
      let start: Store.Row | undefined;
      do {
        const page = yield* query({
          KeyConditionExpression: prefix ? "pk = :pk AND begins_with(sk, :prefix)" : "pk = :pk",
          ExpressionAttributeValues: {
            ":pk": S(Store.userKey(sub)),
            ...(prefix ? { ":prefix": S(prefix) } : {}),
          },
          ...(start ? { ExclusiveStartKey: start } : {}),
        });
        all.push(...(page.Items ?? []));
        start = page.LastEvaluatedKey;
      } while (start);
      return all;
    });

    const readStored = Effect.fn("PutmanPlus.readStored")(function* (
      sub: string,
      keys: readonly string[],
    ) {
      const stored = new Map<string, PutmanPlusItem>();
      const name = yield* tableName;
      let pending = keys.map((sk) => ({ ...userPk(sub), sk: S(sk) }));
      while (pending.length > 0) {
        const result = yield* batchGetItem({
          RequestItems: { [table.LogicalId]: { Keys: pending, ConsistentRead: true } },
        });
        for (const row of result.Responses?.[name] ?? []) {
          const item = Store.readItem(row);
          stored.set(Store.itemKey(item), item);
        }
        pending = (result.UnprocessedKeys?.[name]?.Keys ?? []) as typeof pending;
      }
      return stored;
    });

    const notify = Effect.fn("PutmanPlus.notify")(function* (
      sub: string,
      fromDevice: string,
      seq: number,
    ) {
      const notice: PutmanPlusNotice = { type: "changed", seq };
      const rows = yield* listRows(sub, "CONN#");
      yield* Effect.forEach(
        rows,
        (row) => {
          const id = (row.sk && "S" in row.sk ? row.sk.S : "").slice("CONN#".length);
          if (!id || (row.deviceId && "S" in row.deviceId && row.deviceId.S === fromDevice))
            return Effect.void;
          return connections
            .postToConnection({ ConnectionId: id, Data: JSON.stringify(notice) })
            .pipe(
              Effect.asVoid,
              Effect.catchTags({
                GoneException: () =>
                  deleteItem({ Key: { ...userPk(sub), sk: S(Store.connectionKey(id)) } }),
              }),
              Effect.ignore,
            );
        },
        { concurrency: 10, discard: true },
      );
    });

    const push = Effect.fn("PutmanPlus.push")(function* (sub: string, body: unknown) {
      const request = yield* decode(PutmanPlusPushRequest, body);
      for (let attempt = 0; attempt < 5; attempt++) {
        const stored = yield* readStored(sub, [...new Set(request.changes.map(Store.itemKey))]);
        const { apply, superseded } = Store.planPush(request.changes, stored);
        const meta = yield* getItem({
          Key: { ...userPk(sub), sk: S(Store.metaKey) },
          ConsistentRead: true,
        });
        const counter = Store.readCounter(meta.Item);
        if (apply.length === 0) return { seq: counter, superseded };
        // The counter guard serializes a user's pushes, so seq order is commit order.
        const committed = yield* transactWriteItems({
          TransactItems: [
            {
              Update: {
                Table: table.LogicalId,
                Key: { ...userPk(sub), sk: S(Store.metaKey) },
                UpdateExpression: "SET #counter = :next",
                ConditionExpression:
                  counter === 0 ? "attribute_not_exists(#counter)" : "#counter = :counter",
                ExpressionAttributeNames: { "#counter": "counter" },
                ExpressionAttributeValues: {
                  ":next": N(counter + apply.length),
                  ...(counter === 0 ? {} : { ":counter": N(counter) }),
                },
              },
            },
            ...apply.map((change, index) => ({
              Put: {
                Table: table.LogicalId,
                Item: Store.itemRow(sub, request.deviceId, change, counter + index + 1),
                ConditionExpression: "attribute_not_exists(changedAt) OR changedAt <= :changedAt",
                ExpressionAttributeValues: { ":changedAt": N(change.changedAt) },
              },
            })),
          ],
        }).pipe(
          Effect.as(true),
          Effect.catchTags({ TransactionCanceledException: () => Effect.succeed(false) }),
        );
        if (!committed) continue;
        const seq = counter + apply.length;
        yield* notify(sub, request.deviceId, seq).pipe(Effect.ignore);
        return { seq, superseded };
      }
      return yield* failure(503, "Another device is saving. Try again.");
    });

    const pull = Effect.fn("PutmanPlus.pull")(function* (sub: string, since: number) {
      const page = yield* query({
        IndexName: "bySeq",
        KeyConditionExpression: "pk = :pk AND seq > :since",
        ExpressionAttributeValues: { ":pk": S(Store.userKey(sub)), ":since": N(since) },
        ConsistentRead: true,
        Limit: PUTMAN_PLUS_MAX_PULL_ITEMS,
      });
      const items = (page.Items ?? []).map(Store.readItem);
      return { items, seq: items.at(-1)?.seq ?? since, more: page.LastEvaluatedKey !== undefined };
    });

    const putKeys = Effect.fn("PutmanPlus.putKeys")(function* (sub: string, body: unknown) {
      const { envelope, revision } = yield* decode(PutmanPlusPutKeysRequest, body);
      yield* putItem({
        Item: Store.keysRow(sub, envelope, revision + 1),
        ConditionExpression: revision === 0 ? "attribute_not_exists(pk)" : "revision = :revision",
        ...(revision === 0 ? {} : { ExpressionAttributeValues: { ":revision": N(revision) } }),
      }).pipe(
        Effect.catchTags({
          ConditionalCheckFailedException: () =>
            failure(409, "Your keys changed on another device. Reload and retry."),
        }),
      );
      return { revision: revision + 1 };
    });

    const deleteAccount = Effect.fn("PutmanPlus.deleteAccount")(function* (sub: string) {
      const name = yield* tableName;
      const rows = yield* listRows(sub);
      for (let index = 0; index < rows.length; index += 25) {
        let requests = rows
          .slice(index, index + 25)
          .map((row) => ({ DeleteRequest: { Key: { pk: row.pk!, sk: row.sk! } } }));
        while (requests.length > 0) {
          const result = yield* batchWriteItem({ RequestItems: { [table.LogicalId]: requests } });
          requests = (result.UnprocessedItems?.[name] ?? []) as typeof requests;
        }
      }
      let token: string | undefined;
      do {
        const page = yield* listObjects({
          Prefix: `users/${sub}/`,
          ...(token ? { ContinuationToken: token } : {}),
        });
        const objects = (page.Contents ?? []).flatMap((object) =>
          object.Key ? [{ Key: object.Key }] : [],
        );
        if (objects.length > 0) yield* deleteObjects({ Delete: { Objects: objects, Quiet: true } });
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      yield* admin.adminDeleteUser({ Username: sub });
    });

    const route = Effect.fn("PutmanPlus.route")(function* () {
      const request = yield* HttpServerRequest;
      const url = new URL(request.url, "https://putmanplus.invalid");
      const sub = yield* verify(bearer(request.headers["authorization"]));
      const [, version, resource, id] = url.pathname.split("/");
      if (version !== "v1") return yield* failure(404, "Not found.");
      const method = request.method;
      if (resource === "items" && method === "GET") {
        const since = Number(url.searchParams.get("since") ?? "0");
        if (!Number.isSafeInteger(since) || since < 0)
          return yield* failure(400, "Invalid cursor.");
        return yield* pull(sub, since);
      }
      if (resource === "items" && method === "POST") return yield* push(sub, yield* request.json);
      if (resource === "keys" && method === "GET") {
        const row = yield* getItem({
          Key: { ...userPk(sub), sk: S(Store.keysKey) },
          ConsistentRead: true,
        });
        return Store.readKeys(row.Item);
      }
      if (resource === "keys" && method === "PUT") return yield* putKeys(sub, yield* request.json);
      if (resource === "devices" && method === "GET" && !id)
        return { devices: (yield* listRows(sub, "DEVICE#")).map(Store.readDevice) };
      if (resource === "devices" && id && isDeviceId(id)) {
        if (method === "PUT") {
          const registration = yield* decode(PutmanPlusDeviceRegistration, yield* request.json);
          yield* putItem({
            Item: Store.deviceRow(sub, {
              ...registration,
              id,
              lastSeenAt: yield* Clock.currentTimeMillis,
            }),
          });
          return {};
        }
        if (method === "DELETE") {
          yield* deleteItem({ Key: { ...userPk(sub), sk: S(Store.deviceKey(id)) } });
          return {};
        }
      }
      if (resource === "chats" && isBlobId(id)) {
        if (method === "PUT") {
          const { data } = yield* decode(ChatUpload, yield* request.json);
          yield* putObject({ Key: chatKey(sub, id), Body: data, ContentType: "text/plain" });
          return {};
        }
        if (method === "GET") {
          const object = yield* getObject({ Key: chatKey(sub, id) }).pipe(
            Effect.catchTags({ NoSuchKey: () => failure(404, "No backup for this chat.") }),
          );
          if (!object.Body) return yield* failure(404, "No backup for this chat.");
          const data = yield* Stream.mkString(Stream.decodeText(object.Body)).pipe(
            Effect.mapError(
              () => new HttpFailure({ status: 502, message: "Could not read the backup." }),
            ),
          );
          return { data };
        }
        if (method === "DELETE") {
          yield* deleteObject({ Key: chatKey(sub, id) });
          return {};
        }
      }
      if (resource === "sign-out-everywhere" && method === "POST") {
        yield* admin.adminUserGlobalSignOut({ Username: sub });
        return {};
      }
      if (resource === "account" && method === "DELETE") {
        yield* deleteAccount(sub);
        return {};
      }
      return yield* failure(404, "Not found.");
    });

    yield* AWS.ApiGatewayV2.onWebSocketRoute(sockets, { routeKey: "$connect" }, (event) =>
      Effect.gen(function* () {
        const params = (event as { queryStringParameters?: Record<string, string> })
          .queryStringParameters;
        const deviceId = params?.deviceId ?? "";
        if (!isDeviceId(deviceId)) return { statusCode: 400 };
        const sub = yield* verify(params?.token);
        yield* putItem({
          Item: {
            ...userPk(sub),
            sk: S(Store.connectionKey(event.requestContext.connectionId)),
            deviceId: S(deviceId),
            expiresAt: N(
              Math.floor((yield* Clock.currentTimeMillis) / 1000) + Store.connectionTtlSeconds,
            ),
          },
        });
        return { statusCode: 200 };
      }).pipe(
        Effect.catchTags({ Unauthorized: () => Effect.succeed({ statusCode: 401 }) }),
        Effect.catch((error) =>
          Effect.logError("PutmanPlus socket connect failed", error).pipe(
            Effect.as({ statusCode: 500 }),
          ),
        ),
        Effect.tap((result) =>
          Effect.logInfo("PutmanPlus socket connect", { status: result.statusCode }),
        ),
      ),
    );
    // Clients ping to stay under API Gateway's 10-minute idle timeout; stale rows expire by TTL.
    yield* AWS.ApiGatewayV2.onWebSocketRoute(sockets, { routeKey: "$default" }, () =>
      Effect.succeed({ statusCode: 200 }),
    );

    return {
      fetch: route().pipe(
        Effect.flatMap((body) => HttpServerResponse.json(body)),
        Effect.catchTags({
          Unauthorized: () =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe({ error: "Sign in again." }, { status: 401 }),
            ),
          HttpFailure: (error) =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe({ error: error.message }, { status: error.status }),
            ),
        }),
        Effect.catch((error) =>
          Effect.logError("PutmanPlus request failed", error).pipe(
            Effect.as(
              HttpServerResponse.jsonUnsafe(
                { error: "PutmanPlus is unavailable." },
                { status: 500 },
              ),
            ),
          ),
        ),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        AWS.DynamoDB.GetItemHttp,
        AWS.DynamoDB.PutItemHttp,
        AWS.DynamoDB.DeleteItemHttp,
        AWS.DynamoDB.QueryHttp,
        AWS.DynamoDB.BatchGetItemHttp,
        AWS.DynamoDB.BatchWriteItemHttp,
        AWS.DynamoDB.TransactWriteItemsHttp,
        AWS.Cognito.UserPoolAdminHttp,
        AWS.S3.PutObjectHttp,
        AWS.S3.GetObjectHttp,
        AWS.S3.DeleteObjectHttp,
        AWS.S3.ListObjectsV2Http,
        AWS.S3.DeleteObjectsHttp,
        AWS.ApiGatewayV2.ManageConnectionsHttp,
        AWS.Lambda.WebSocketEventSource,
      ),
    ),
  ),
) {}
