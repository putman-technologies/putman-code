import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthSessionId,
  type AuthEnvironmentScope,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
  PersonId,
  PullRequestDiffResult,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as PullRequestHttp from "./http.ts";
import { ActingMember } from "../people/ActingMember.ts";
import * as People from "../people/People.ts";
import * as PullRequestService from "./PullRequestService.ts";

class PullRequestTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.pullRequests,
) {}

const decodeDiff = Schema.decodeUnknownSync(Schema.toCodecJson(PullRequestDiffResult));

it.effect("returns 200 JSON without 304 on POST pull request diffs and enforces read scope", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let allowed = true;
      let personId: PersonId | undefined;
      const actedAs: Array<string> = [];
      const currentDiff: PullRequestDiffResult = {
        patch: "diff --git a/a.ts b/a.ts\n+export const x = 1;\n",
        truncated: false,
        nextCursor: null,
      };
      const routes = HttpApiBuilder.layer(PullRequestTestApi).pipe(
        Layer.provide(PullRequestHttp.layer),
        Layer.provide(
          Layer.mock(PullRequestService.PullRequestService)({
            diff: () =>
              Effect.flatMap(ActingMember, (acting) =>
                Effect.sync(() => actedAs.push(acting?.personId ?? "owner")),
              ).pipe(Effect.as(currentDiff)),
          }),
        ),
        Layer.provide(
          Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
            Effect.suspend(() =>
              effect.pipe(
                Effect.provideService(EnvironmentAuthenticatedPrincipal, {
                  sessionId: AuthSessionId.make("test-session"),
                  subject: "test",
                  method: "bearer-access-token",
                  scopes: new Set<AuthEnvironmentScope>(allowed ? ["orchestration:read"] : []),
                  ...(personId === undefined ? {} : { personId }),
                }),
              ),
            ),
          ),
        ),
        Layer.provide(Layer.mock(People.People)({ allows: () => Effect.succeed(true) })),
        Layer.provide(HttpPlatform.layer),
        Layer.provide(Etag.layerWeak),
        Layer.provide(NodeServices.layer),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      const postDiff = (headers?: Record<string, string>) =>
        Effect.promise(() =>
          handler(
            new Request("http://localhost/api/pull-requests/diff", {
              method: "POST",
              headers: { "content-type": "application/json", ...headers },
              body: JSON.stringify({
                projectId: "project-1",
                repository: "owner/repo",
                number: 42,
              }),
            }),
          ),
        );

      const initial = yield* postDiff();
      expect(initial.status).toBe(200);
      expect(initial.headers.get("content-type")).toBe("application/json");
      expect(decodeDiff(yield* Effect.promise(() => initial.json()))).toEqual(currentDiff);

      // RFC 9110 §13.1.2 forbids 304 Not Modified responses to POST requests.
      for (const ifNoneMatch of ['"stale"', "*"]) {
        const response = yield* postDiff({ "if-none-match": ifNoneMatch });
        expect(response.status).toBe(200);
        expect(decodeDiff(yield* Effect.promise(() => response.json()))).toEqual(currentDiff);
      }

      // A member's diff is read as them, which holds it to the project's own repositories.
      personId = PersonId.make("person:sam");
      expect((yield* postDiff()).status).toBe(200);
      expect(actedAs.at(-1)).toBe("person:sam");
      expect(actedAs[0]).toBe("owner");

      allowed = false;
      const forbidden = yield* postDiff();
      expect(forbidden.status).toBe(403);
    }),
  ),
);
