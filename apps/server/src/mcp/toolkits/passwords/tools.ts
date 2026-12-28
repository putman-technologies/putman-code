import {
  OrchestratorMcpFailure,
  PasswordGetInput,
  PasswordGetResult,
  PasswordSaveInput,
  PasswordSaveResult,
  PasswordSearchInput,
  PasswordSearchResult,
  PasswordToolError,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as PasswordVault from "../../../passwords/PasswordVault.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  PasswordVault.PasswordVault,
  SecretRequests.SecretRequests,
];

const failure = Schema.Union([PasswordToolError, OrchestratorMcpFailure]);

const PasswordSearchTool = Tool.make("password_search", {
  description:
    "Find items in the user's 1Password by title, username, website or tag; never returns secrets. A server's service account sees only vaults shared with it; for every vault, pass the Mac's `environmentId` from t3_environment_links.",
  parameters: PasswordSearchInput,
  success: PasswordSearchResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Search passwords")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromMembers);

const PasswordGetTool = Tool.make("password_get", {
  description:
    'Read a 1Password item\'s field (default: its password) by `delivery`, and list its fields without values. `field: "otp"` gives the current one-time code. Never print a value or keep it in files or chat.',
  parameters: PasswordGetInput,
  success: PasswordGetResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Get password")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromMembers);

const PasswordSaveTool = Tool.make("password_save", {
  description:
    "Save a login, password or API credential to 1Password, or change `item`. Take the secret from one of generate, secretRef, file or value; with none, a change keeps the stored one. Returns its op:// reference.",
  parameters: PasswordSaveInput,
  success: PasswordSaveResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Save password")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromMembers);

export const PasswordsToolkit = Toolkit.make(PasswordSearchTool, PasswordGetTool, PasswordSaveTool);
