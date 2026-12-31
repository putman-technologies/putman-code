import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as NotesVault from "../../../notesVault/NotesVault.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    NotesVault.NotesVault,
  ],
};

const NotePath = Schema.Struct({ path: Schema.String });

const VaultSearchTool = Tool.make("t3_vault_search", {
  ...shared,
  description:
    "Search the user's notes vault (Markdown notes shared across their machines) for past decisions and context. Every query word must match a note's path or text; an empty query lists recent notes.",
  parameters: Schema.Struct({
    query: Schema.String,
    limit: Schema.optionalKey(Schema.Int.annotate({ description: "Default 20, max 50." })),
  }),
  success: Schema.Struct({
    notes: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        modifiedAt: Schema.optionalKey(Schema.String),
        lines: Schema.Array(Schema.String),
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyInOwnerThreadsWithNotesVault);

const VaultReadTool = Tool.make("t3_vault_read", {
  ...shared,
  description: "Read a note from the user's notes vault by its vault-relative path.",
  parameters: NotePath,
  success: Schema.Struct({
    path: Schema.String,
    content: Schema.String,
    truncated: Schema.Boolean,
    modifiedAt: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyInOwnerThreadsWithNotesVault);

const VaultWriteTool = Tool.make("t3_vault_write", {
  ...shared,
  description:
    "Write a note in the user's notes vault. `path` is vault-relative; \".md\" is added. `create` fails if the note exists, `replace` overwrites, `append` adds on a new line. Notes sync to the user's other devices: never write secrets.",
  parameters: Schema.Struct({
    path: Schema.String,
    content: Schema.String,
    mode: Schema.Literals(["create", "replace", "append"]),
  }),
  success: NotePath,
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyInOwnerThreadsWithNotesVault);

const VaultLogTool = Tool.make("t3_vault_log", {
  ...shared,
  dependencies: [...shared.dependencies, ProjectService.ProjectService],
  description:
    "Add one line about work you finished or a decision made to this machine's daily log in the user's notes vault. It syncs to the user's other devices: never write secrets.",
  parameters: Schema.Struct({ entry: Schema.String }),
  success: NotePath,
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyInOwnerThreadsWithNotesVault);

export const NotesVaultToolkit = Toolkit.make(
  VaultSearchTool,
  VaultReadTool,
  VaultWriteTool,
  VaultLogTool,
);
