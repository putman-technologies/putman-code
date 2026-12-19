import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { ChildProcess } from "effect/process";

import {
  isServiceAccountConfig,
  type OnePasswordSecretProviderConfig,
} from "../shared/definition.ts";

const ONE_PASSWORD_BINARY = "op";

/**
 * Runs `op <command> <args>` as the configured sign-in. An app sign-in names its account with
 * `--account`; a service account passes its token only through the environment, so it never
 * shows in a process list. `--cache=false` skips the `op daemon`, which hangs on prompts a
 * background server cannot show.
 */
export const runOnePassword = Effect.fn("OnePassword.run")(function* (
  config: OnePasswordSecretProviderConfig,
  command: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  options?: { readonly maxStdoutBytes: number },
) {
  const serviceAccount = isServiceAccountConfig(config);
  const spawnCommand = yield* resolveSpawnCommand(ONE_PASSWORD_BINARY, [
    "--cache=false",
    ...command,
    ...(serviceAccount ? [] : [`--account=${config.account}`]),
    ...args,
  ]);
  return yield* spawnAndCollect(
    ONE_PASSWORD_BINARY,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      shell: spawnCommand.shell,
      ...(serviceAccount
        ? {
            env: { OP_SERVICE_ACCOUNT_TOKEN: Redacted.make(config.serviceAccountToken) },
            extendEnv: true,
          }
        : {}),
    }),
    options,
  );
});
