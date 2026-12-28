import { AuthOrchestrationReadScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  asRequestMember,
  requireEnvironmentScope,
  requireProjectVisible,
} from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import * as People from "../people/People.ts";
import * as PullRequestService from "./PullRequestService.ts";

// Large patches benefit from HTTP compression and flow control.
export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pullRequests",
  Effect.fnUntraced(function* (handlers) {
    const pullRequests = yield* PullRequestService.PullRequestService;
    const people = yield* People.People;
    return handlers.handle(
      "diff",
      Effect.fn("environment.pullRequests.diff")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.identifier);
        yield* requireEnvironmentScope(AuthOrchestrationReadScope);
        yield* requireProjectVisible(people, args.payload.projectId);
        // A member's diff must be of a repository of the project they name.
        return yield* pullRequests.diff(args.payload).pipe(asRequestMember, traceLocalHandlerWork);
      }),
    );
  }),
);
