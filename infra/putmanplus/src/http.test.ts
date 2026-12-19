import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { jsonBody } from "./http.ts";

const post = (body: string) =>
  HttpServerRequest.fromWeb(
    new Request("https://putmanplus.invalid/v1/items", { method: "POST", body }),
  );

describe("jsonBody", () => {
  it.effect("turns a body that isn't JSON into a 400", () =>
    Effect.gen(function* () {
      const truncated = '{"deviceId": "device-aaaaaaaa", "changes": [';
      // Read directly, the parse fails as HttpServerError, which the handler answered with a 500.
      const raw = yield* post(truncated).json.pipe(
        Effect.as("parsed"),
        Effect.catchTags({ HttpServerError: (error) => Effect.succeed(error._tag) }),
      );
      expect(raw).toBe("HttpServerError");
      const status = yield* jsonBody(post(truncated).json).pipe(
        Effect.as(200),
        Effect.catchTags({ HttpFailure: (error) => Effect.succeed(error.status) }),
      );
      expect(status).toBe(400);
    }),
  );

  it.effect("passes a JSON body through", () =>
    Effect.gen(function* () {
      expect(yield* jsonBody(post('{"a":1}').json)).toEqual({ a: 1 });
    }),
  );
});
