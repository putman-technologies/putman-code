import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";

export const BrainPageInput = Schema.Struct({
  projectId: ProjectId,
  query: Schema.String.check(Schema.isMaxLength(512)),
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export const BrainPage = Schema.Struct({
  enabled: Schema.Boolean,
  hasMore: Schema.Boolean,
  entries: Schema.Array(
    Schema.Struct({
      sourceId: Schema.String,
      threadId: Schema.String,
      kind: Schema.String,
      recordedAt: Schema.String,
      excerpt: Schema.String,
      filesPending: Schema.Boolean,
      files: Schema.Array(Schema.String),
    }),
  ),
});
export const AgentOrchestratorProject = Schema.Struct({ projectId: ProjectId });
const SessionId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
export const AgentOrchestratorDirectory = Schema.Array(
  Schema.Struct({
    projectId: ProjectId,
    id: SessionId,
    name: Schema.String,
    role: Schema.String,
    agent: Schema.String,
    status: Schema.String,
  }),
);
export const AgentOrchestratorChatInput = Schema.Struct({
  projectId: ProjectId,
  sessionId: SessionId,
  before: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
const AOAgent = Schema.Literals(["codex", "claude-code"]);
export const AgentOrchestratorChoice = Schema.Struct({
  agent: AOAgent,
  model: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
});
export type AgentOrchestratorChoice = typeof AgentOrchestratorChoice.Type;
export const AgentOrchestratorModelInput = Schema.Struct({
  projectId: ProjectId,
  sessionId: Schema.optionalKey(SessionId),
});
export const AgentOrchestratorModels = Schema.Struct({
  agents: Schema.Array(
    Schema.Struct({
      agent: AOAgent,
      label: Schema.String,
      models: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
    }),
  ),
  selected: Schema.optionalKey(
    Schema.Struct({ agent: Schema.String, model: Schema.optionalKey(Schema.String) }),
  ),
});
export const AgentOrchestratorChat = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  mode: Schema.String,
  agent: Schema.optionalKey(Schema.String),
  requests: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        kind: Schema.Literals(["approval", "user_input"]),
        requestId: Schema.String,
        summary: Schema.String,
        command: Schema.optionalKey(Schema.String),
        decisions: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
      }),
    ),
  ),
  before: Schema.NullOr(Schema.Int),
  messages: Schema.Array(
    Schema.Struct({ sequence: Schema.Int, role: Schema.String, text: Schema.String }),
  ),
});
export const AgentOrchestratorAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("register") }),
  Schema.Struct({
    kind: Schema.Literal("switchModel"),
    sessionId: SessionId,
    choice: AgentOrchestratorChoice,
  }),
  Schema.Struct({
    kind: Schema.Literal("resolveApproval"),
    sessionId: SessionId,
    requestId: SessionId,
    decisionId: SessionId,
  }),
  Schema.Struct({
    kind: Schema.Literal("message"),
    sessionId: SessionId,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
  }),
  Schema.Struct({
    kind: Schema.Literal("start"),
    choice: Schema.optionalKey(AgentOrchestratorChoice),
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
  }),
]);
export type AgentOrchestratorAction = typeof AgentOrchestratorAction.Type;
export const AgentOrchestratorOverview = Schema.Struct({
  registered: Schema.Boolean,
  sessions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      role: Schema.String,
      status: Schema.String,
      branch: Schema.String,
      pullRequests: Schema.Array(
        Schema.Struct({
          number: Schema.Int,
          ci: Schema.optionalKey(Schema.String),
          review: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});
export type AgentOrchestratorOverview = typeof AgentOrchestratorOverview.Type;

export class WorkspacePageError extends Schema.TaggedError<WorkspacePageError>()(
  "WorkspacePageError",
  {
    message: Schema.String,
  },
) {}
