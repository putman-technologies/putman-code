import { HELP_BODY_MAX_LENGTH, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as HelpRequests from "../../../help/HelpRequests.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ASK_OWNER_FOR_HELP_TOOL_NAME = "ask_owner_for_help";

// Offered only in a member's threads: in the owner's own there is no one to ask.
// It changes nothing in the workspace, so read-only sandboxes and plan mode may use it.
const AskOwnerForHelpTool = Tool.make(ASK_OWNER_FOR_HELP_TOOL_NAME, {
  description:
    "Ask this server's owner for help with this thread. They get an alert and answer with notes in the thread, which the person you work with reads; you don't. Use it when you are blocked on something only the owner can give or decide, such as access, a key, a setting or a call about the project, and tell the person you asked. Don't use it for questions the person can answer.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(HELP_BODY_MAX_LENGTH),
    ).annotate({ description: "What you need from the owner, in a sentence or two." }),
  }),
  success: Schema.Struct({ message: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HelpRequests.HelpRequests,
  ],
})
  .annotate(Tool.Title, "Ask the owner for help")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyInMembersThreads);

export const HelpToolkit = Toolkit.make(AskOwnerForHelpTool);
