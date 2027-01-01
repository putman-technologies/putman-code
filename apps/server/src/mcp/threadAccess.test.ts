import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  PersonId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as People from "../people/People.ts";
import { peopleReads } from "../people/People.testkit.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";
import {
  assertTargetWithinLimits,
  readCaller,
  readThread,
  resolveProjectId,
} from "./threadAccess.ts";

const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
const claudeCode: McpInvocationContext.McpClientCaller = {
  sessionId: "thread-access",
  label: "Claude Code",
  access: "full-access",
};
const client: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:thread-access"),
  requestNamespace: "client:thread-access",
  thread: undefined,
  client: claudeCode,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const linksHint =
  "Thread ids belong to one environment: for a thread on a linked one, find it with `t3_environment_links` and pass its `environmentId` to a tool that takes one.";

const readBare = (
  existing: ReadonlyArray<OrchestrationV2ThreadShell | ThreadId>,
  scope: McpInvocationContext.McpInvocationScope = client,
  threadId: ThreadId = bareId,
) => {
  const shells = existing.map((shell) =>
    typeof shell === "string" ? liveThreadShell(shell) : shell,
  );
  return readThread(threadId).pipe(
    Effect.flip,
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
      }),
    ),
  );
};

it.effect("points a bare uuid at the mcp: thread it belongs to", () =>
  Effect.gen(function* () {
    const error = yield* readBare([ThreadId.make(`mcp:${bareId}`)]);

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toBe(
      `The thread was not found. Did you mean \`mcp:${bareId}\`? ${linksHint}`,
    );
  }),
);

it.effect("points an attached thread's thread_ context id at the thread it names", () =>
  Effect.gen(function* () {
    const error = yield* readBare([bareId], client, ThreadId.make(`thread_${bareId}`));

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toBe(
      `The thread was not found. Did you mean \`${bareId}\`? ${linksHint}`,
    );
  }),
);

it.effect("identifies the target and effective caller ceiling when a thread write is refused", () =>
  Effect.gen(function* () {
    for (const [runtimeMode, interactionMode, code] of [
      ["approval-required", "default", "runtime_mode_escalation_denied"],
      ["full-access", "plan", "interaction_mode_escalation_denied"],
      ["approval-required", "plan", "runtime_mode_escalation_denied"],
    ] as const) {
      const target = liveThreadShell(bareId, { runtimeMode: "full-access" });
      const error = yield* assertTargetWithinLimits({ runtimeMode, interactionMode }, target).pipe(
        Effect.flip,
      );

      expect(error.code).toBe(code);
      expect(error.message).toContain(bareId);
      expect(error.message).toContain("full-access/default");
      expect(error.message).toContain(`${runtimeMode}/${interactionMode}`);
      expect(error.message).not.toMatch(/child|parent mode/i);
    }
  }),
);

it.effect("tells callers when an environmentId was passed as threadId", () =>
  Effect.gen(function* () {
    const error = yield* readBare([], client, ThreadId.make(client.environmentId));

    expect(error.code).toBe("thread_not_found");
    expect(error.message).toContain("this environment's id, not a thread id");
    expect(error.message).toContain("t3-thread://v2/<environmentId>/<threadId>");
    expect(error.message).not.toContain("t3_environment_links");
  }),
);

it.effect("shows a teammate's agent only the threads and projects shared with them", () =>
  Effect.gen(function* () {
    const joelene = PersonId.make("person:joelene");
    const memberThread = ThreadId.make("thread:member");
    const ownerShared = ThreadId.make("thread:owner-shared");
    const ownerPrivate = ThreadId.make("thread:owner-private");
    const ownerUntagged = ThreadId.make("thread:owner-untagged");
    const privateProject = ProjectId.make("project:private");
    const shells = [
      { ...liveThreadShell(memberThread), createdByPersonId: joelene },
      liveThreadShell(ownerShared),
      { ...liveThreadShell(ownerPrivate), projectId: privateProject },
      liveThreadShell(ownerUntagged),
    ];
    const read: Array<ThreadId> = [];
    const member: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("environment:thread-access"),
      requestNamespace: `provider:${memberThread}`,
      thread: {
        threadId: memberThread,
        providerSessionId: `provider:${memberThread}`,
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
      person: joelene,
    };
    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, member),
        Effect.provide(
          Layer.merge(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (threadId) =>
                Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
              getProjectThreadRecords: ({ projectId, threadId }) => {
                read.push(threadId);
                return Effect.fail(
                  new ThreadManagement.ThreadManagementThreadNotFoundError({ projectId, threadId }),
                );
              },
            }),
            Layer.mock(People.People)(
              peopleReads({
                shared: [liveThreadShell(memberThread).projectId],
                tagged: [ownerShared],
                threads: new Map(shells.map((shell) => [shell.id, shell])),
              }),
            ),
          ),
        ),
      );

    yield* provide(readThread(ownerShared).pipe(Effect.flip));
    const hidden = yield* provide(readThread(ownerPrivate).pipe(Effect.flip));

    const untagged = yield* provide(readThread(ownerUntagged).pipe(Effect.flip));

    expect(read).toEqual([ownerShared]);
    expect(untagged).toMatchObject({ code: "thread_not_found" });
    expect(hidden).toMatchObject({
      code: "thread_not_found",
      message: "The thread was not found.",
    });
    const context = yield* provide(readCaller());
    expect(
      yield* provide(resolveProjectId(context, privateProject).pipe(Effect.flip)),
    ).toMatchObject({
      code: "invalid_request",
      message: `Project ${privateProject} was not found.`,
    });
  }),
);
