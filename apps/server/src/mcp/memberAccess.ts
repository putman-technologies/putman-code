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

/** A member reads every thread of a shared project but acts only in the ones they started. */
export const canOperateThread = (
  access: MemberAccess | undefined,
  thread: Pick<OrchestrationV2ThreadShell, "projectId" | "createdByPersonId">,
) =>
  access === undefined ||
  (access.sharedProjectIds.has(thread.projectId) && thread.createdByPersonId === access.personId);

/** `what` follows "cannot". */
export const memberRefused = (what: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `A teammate's thread cannot ${what}: that belongs to this environment's owner.`,
  });

export const notOperable = (threadId: ThreadId) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `Thread ${threadId} was started by someone else. A teammate's agent can read it but acts only in threads its own person started.`,
  });

export const projectNotShared = (projectId: ProjectId) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `Project ${projectId} was not found.`,
  });
