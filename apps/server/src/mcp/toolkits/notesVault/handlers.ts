import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as NotesVault from "../../../notesVault/NotesVault.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { NotesVaultToolkit } from "./tools.ts";

const toolFailure = (error: NotesVault.NotesVaultError) =>
  new OrchestratorMcpFailure({
    code: error._tag === "NotesVaultIoError" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(NotesVaultToolkit, {
  t3_vault_search: McpToolAccess.usesNotesVault((params) =>
    NotesVault.NotesVault.pipe(
      Effect.flatMap((vault) => vault.search(params)),
      Effect.mapError(toolFailure),
    ),
  ),
  t3_vault_read: McpToolAccess.usesNotesVault((params) =>
    NotesVault.NotesVault.pipe(
      Effect.flatMap((vault) => vault.read(params)),
      Effect.mapError(toolFailure),
    ),
  ),
  t3_vault_write: McpToolAccess.usesNotesVault((params) =>
    NotesVault.NotesVault.pipe(
      Effect.flatMap((vault) => vault.write(params)),
      Effect.mapError(toolFailure),
    ),
  ),
  t3_vault_log: McpToolAccess.usesNotesVault(({ entry }, { caller }) =>
    Effect.gen(function* () {
      const vault = yield* NotesVault.NotesVault;
      const projects = yield* ProjectService.ProjectService;
      // An unread project only leaves its name out of the line.
      const project =
        caller === undefined
          ? Option.none()
          : yield* projects
              .getById(caller.projectId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
      return yield* vault
        .log({
          entry,
          context: {
            ...(Option.isSome(project) ? { project: project.value.title } : {}),
            ...(caller === undefined ? {} : { thread: caller.title }),
          },
        })
        .pipe(Effect.mapError(toolFailure));
    }),
  ),
});
