import {
  OrchestratorMcpFailure,
  type PasswordDelivery,
  type PasswordGetResult,
  PasswordToolError,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import * as PasswordVault from "../../../passwords/PasswordVault.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { type Caller, loadCaller } from "../../threadAccess.ts";
import { PasswordsToolkit } from "./tools.ts";

type ReadResult = PasswordVault.PasswordReadResult;

const invalid = (reason: string) => new PasswordToolError({ code: "invalid_request", reason });

// Each delivery gets its own file, so a command holding an earlier path never reads a newer value.
let delivered = 0;

/**
 * Hands a read value to the calling thread as asked. A linked environment that forwarded the
 * call gets the value back instead, and delivers it on its own side (see `afterForwarding`).
 */
const deliver = Effect.fn("passwords.deliver")(function* (
  read: ReadResult,
  delivery: PasswordDelivery | undefined,
  caller: Caller,
): Effect.fn.Return<PasswordGetResult, PasswordToolError, SecretRequests.SecretRequests> {
  if (caller.scope.client?.linked === true) return read;
  const wanted = delivery ?? "file";
  if (wanted === "reveal") return read;
  const thread = caller.caller;
  if (thread === undefined) {
    return yield* invalid(
      'A file or secretRef goes to a calling thread, and this call has none. Use `delivery: "reveal"`.',
    );
  }
  const { value, ...rest } = read;
  const secrets = yield* SecretRequests.SecretRequests;
  const failed = Effect.mapError(
    (error: { readonly message: string }) =>
      new PasswordToolError({ code: "failed", reason: error.message, cause: error }),
  );
  if (wanted === "secretRef") {
    const secretRef = yield* secrets
      .issueRef({ threadId: thread.id, projectId: thread.projectId, value })
      .pipe(failed);
    return { ...rest, secretRef } satisfies PasswordGetResult;
  }
  delivered += 1;
  const now = yield* Clock.currentTimeMillis;
  const file = yield* secrets
    .savePasted({
      threadId: thread.id,
      requestNamespace: "1password",
      requestKey: `${now}-${delivered}`,
      value,
    })
    .pipe(failed);
  return { ...rest, file } satisfies PasswordGetResult;
});

const sourceCount = (params: {
  readonly generate?: unknown;
  readonly secretRef?: unknown;
  readonly file?: unknown;
  readonly value?: unknown;
}) =>
  [params.generate, params.secretRef, params.file, params.value].filter(
    (source) => source !== undefined,
  ).length;

export const layer = McpToolAccess.toLayer(PasswordsToolkit, {
  password_search: McpToolAccess.usesPasswords(({ environmentId: _here, ...params }) =>
    Effect.gen(function* () {
      const vault = yield* PasswordVault.PasswordVault;
      return yield* vault.search(params);
    }),
  ),

  password_get: McpToolAccess.afterForwarding(
    McpToolAccess.usesPasswords(({ environmentId: _here, delivery, ...params }, caller) =>
      Effect.gen(function* () {
        const vault = yield* PasswordVault.PasswordVault;
        return yield* deliver(yield* vault.read(params), delivery, caller);
      }),
    ),
    // The linked environment read the value for this one; deliver it here, where the agent runs.
    (params, _environmentId, result: PasswordGetResult) =>
      Effect.gen(function* () {
        if (result.value === undefined) {
          return yield* new PasswordToolError({
            code: "failed",
            reason:
              "The linked machine did not send the value back. Update PutmanCode there, then try again.",
          });
        }
        const { file: _file, secretRef: _secretRef, value, ...read } = result;
        return yield* deliver(
          { ...read, value },
          params.delivery,
          // Delivered as this environment's own caller, never as the link it came back over.
          yield* loadCaller().pipe(
            Effect.map((caller) => ({
              ...caller,
              scope: { ...caller.scope, client: undefined },
            })),
          ),
        );
      }),
  ),

  password_save: McpToolAccess.usesPasswords(
    ({ environmentId: _here, secretRef, file, value, ...params }, caller) =>
      Effect.gen(function* () {
        if (sourceCount({ ...params, secretRef, file, value }) > 1) {
          return yield* invalid("Pass one of generate, secretRef, file or value.");
        }
        const vault = yield* PasswordVault.PasswordVault;
        if (secretRef === undefined) {
          const secret = file === undefined ? value : yield* vault.readSecretFile(file);
          return yield* vault.save({ ...params, ...(secret === undefined ? {} : { secret }) });
        }
        const thread = caller.caller;
        if (thread === undefined) {
          return yield* invalid(
            "A `secretRef` can only be used from the thread that asked for it.",
          );
        }
        const secrets = yield* SecretRequests.SecretRequests;
        const secret = yield* secrets
          .consume({ ref: secretRef, projectId: thread.projectId })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        // The ref is spent now. If the save fails, keep the value under a new ref so a fixable
        // mistake (a vault name, say) does not make the user type the secret again.
        return yield* vault.save({ ...params, secret }).pipe(
          Effect.catchTags({
            PasswordToolError: (error) =>
              secrets
                .issueRef({ threadId: thread.id, projectId: thread.projectId, value: secret })
                .pipe(
                  Effect.matchEffect({
                    onFailure: () => Effect.fail(error),
                    onSuccess: (kept) =>
                      Effect.fail(
                        new PasswordToolError({
                          code: error.code,
                          reason: `${error.reason} The value is kept as secretRef \`${kept}\` for 24 hours: retry with it.`,
                          cause: error,
                        }),
                      ),
                  }),
                ),
          }),
        );
      }),
    // A ref or file is on this machine; the linked one could not read it.
    (params) =>
      params.secretRef !== undefined || params.file !== undefined
        ? Effect.fail(
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "A secretRef or file stays on this machine. To save on a linked machine, use `generate`, or save here by leaving out environmentId.",
            }),
          )
        : Effect.void,
  ),
});
