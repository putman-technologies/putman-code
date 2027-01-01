import {
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadShell,
  type PersonId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as People from "../people/People.ts";
import * as visibility from "../people/visibility.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

/** What a member's thread may see over MCP. The owner has none: `undefined` sees everything. */
export interface MemberAccess {
  readonly personId: PersonId;
  readonly sharedProjectIds: ReadonlySet<ProjectId>;
}

const NOTHING_SHARED: ReadonlySet<ProjectId> = new Set();

export const memberAccess = Effect.fn("mcp.memberAccess")(function* (
  scope: Pick<McpInvocationScope, "person">,
) {
  const personId = scope.person;
  if (personId === undefined) return undefined;
  const people = yield* Effect.serviceOption(People.People);
  // Without the directory nothing is shared: a member never falls back to the owner's view.
  if (Option.isNone(people)) return { personId, sharedProjectIds: NOTHING_SHARED };
  const access = yield* people.value.accessFor(personId);
  return {
    personId,
    sharedProjectIds: access.kind === "member" ? access.sharedProjectIds : NOTHING_SHARED,
  } satisfies MemberAccess;
});

export const canSeeProject = (access: MemberAccess | undefined, projectId: ProjectId) =>
  access === undefined || access.sharedProjectIds.has(projectId);

type PersonThread = Pick<OrchestrationV2ThreadShell, "projectId" | "createdByPersonId">;

const threadView = Effect.fnUntraced(function* (scope: Pick<McpInvocationScope, "person">) {
  const people = yield* Effect.serviceOption(People.People);
  if (Option.isSome(people)) {
    return { view: yield* people.value.viewFor(scope.person), people: people.value };
  }
  const view: People.ThreadView =
    scope.person === undefined
      ? undefined
      : { personId: scope.person, projectIds: NOTHING_SHARED, tagged: new Set() };
  return { view, people: undefined };
});

/** The ones of these threads the calling agent's person sees: their own and those shared by a tag. */
export const visibleThreads = Effect.fn("mcp.visibleThreads")(function* <
  T extends PersonThread & { readonly id: ThreadId },
>(scope: Pick<McpInvocationScope, "person">, threads: ReadonlyArray<T>) {
  const { view, people } = yield* threadView(scope);
  if (view === undefined) return threads;
  const tagged =
    people === undefined || view.tagged.size === 0
      ? new Set<ThreadId>()
      : new Set(
          yield* people.visibleThreadIds(
            view,
            threads.map(({ id }) => id),
          ),
        );
  return threads.filter((thread) => visibility.canSeeThread(view, thread) || tagged.has(thread.id));
});

export const canSeeThread = (
  scope: Pick<McpInvocationScope, "person">,
  thread: PersonThread & { readonly id: ThreadId },
) => visibleThreads(scope, [thread]).pipe(Effect.map((visible) => visible.length > 0));

/** An agent acts only in threads its own person started, even where a tag lets it read more. */
export const canOperateThread = (scope: Pick<McpInvocationScope, "person">, thread: PersonThread) =>
  threadView(scope).pipe(Effect.map(({ view }) => visibility.canOperateThread(view, thread)));

export const hiddenThreadIds = (scope: Pick<McpInvocationScope, "person">) =>
  threadView(scope).pipe(
    Effect.flatMap(({ view, people }) =>
      people === undefined || view === undefined ? Effect.undefined : people.hiddenThreadIds(view),
    ),
  );

/** `what` follows "cannot". */
export const memberRefused = (what: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `A teammate's thread cannot ${what}: that belongs to this environment's owner.`,
  });

export const notOperable = (threadId: ThreadId) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `Thread ${threadId} was started by someone else. An agent acts only in threads its own person started.`,
  });

export const projectNotShared = (projectId: ProjectId) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `Project ${projectId} was not found.`,
  });
