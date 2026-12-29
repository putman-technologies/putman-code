import { HelpError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as HelpRequests from "../../../help/HelpRequests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { HelpToolkit } from "./tools.ts";

const failure = (error: HelpError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "unavailable" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const handlers = {
  ask_owner_for_help: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const help = yield* HelpRequests.HelpRequests;
      const threadId = scope.thread?.threadId;
      const person = scope.person;
      if (
        threadId === undefined ||
        person === undefined ||
        person === McpInvocationContext.UNRESOLVED_PERSON
      ) {
        return yield* failure(new HelpError({ reason: "owner_thread" }));
      }
      const body = input.message.trim();
      // Asked already and not solved: the owner was alerted, so add this as a note instead.
      const asNote = yield* help
        .post({ post: { kind: "request", threadId, body }, author: person, via: "agent" })
        .pipe(
          Effect.as(false),
          Effect.catchIf(
            (error) => error.reason === "already_open",
            () =>
              help
                .post({ post: { kind: "note", threadId, body }, author: person, via: "agent" })
                .pipe(Effect.as(true)),
          ),
          Effect.mapError(failure),
        );
      return {
        message: asNote
          ? "The owner was already asked for help on this thread, so your message was added to that request as a note. Their answers come to the person you work with, not to you."
          : "The owner was alerted. Their answers come to the person you work with as notes in this thread, not to you. Tell the person you asked.",
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HelpToolkit.tools>;

export const layer = McpToolAccess.toLayer(HelpToolkit, handlers);
