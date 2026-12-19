import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { assert, it } from "@effect/vitest";
import { SecretProviderId, SecretProviderKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import * as ServerSettings from "../serverSettings.ts";
import * as PasswordVault from "./PasswordVault.ts";

// The Mac in the report: two app sign-ins, named in Settings unlike their ids.
const appSignIn = (label: string, account: string) => ({
  kind: SecretProviderKind.make("one_password"),
  label,
  config: { account },
});
const providers = {
  [SecretProviderId.make("1password")]: appSignIn("1Password Personal", "my.1password.com"),
  [SecretProviderId.make("business")]: appSignIn("Business", "relay9operations.1password.com"),
};

/** A 1Password with no items that records which account each `op` call used. */
const vaultWithFakeOp = () => {
  const accounts: Array<string | undefined> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      const { args } = command as unknown as { readonly args: ReadonlyArray<string> };
      accounts.push(args.find((arg) => arg.startsWith("--account="))?.slice("--account=".length));
      const exitCode = Effect.succeed(ChildProcessSpawner.ExitCode(0));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode,
        exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode("[]")),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  const layer = PasswordVault.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerSettings.layerTest({ secretProviders: providers }),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        NodeFileSystem.layer,
        NodePath.layer,
      ),
    ),
  );
  return { accounts, layer };
};

it.effect("picks a 1Password provider by the name shown in Settings or by id, in any case", () => {
  const { accounts, layer } = vaultWithFakeOp();
  return Effect.gen(function* () {
    const vault = yield* PasswordVault.PasswordVault;
    for (const provider of ["Business", "business", " BUSINESS "]) {
      yield* vault.search({ provider });
    }
    yield* vault.search({ provider: "1password Personal" });
    yield* vault.search({ provider: "1password" });
    assert.deepStrictEqual(
      [...new Set(accounts.slice(0, 6))],
      ["relay9operations.1password.com"],
      "every spelling of Business signs in to the business account",
    );
    assert.deepStrictEqual(accounts.slice(6), [
      "my.1password.com",
      "my.1password.com",
      "my.1password.com",
      "my.1password.com",
    ]);

    const unknown = yield* Effect.flip(vault.search({ provider: "Work" }));
    assert.strictEqual(
      unknown.reason,
      'No 1Password provider "Work" here. Providers: 1Password Personal (1password), Business (business).',
    );
    const unnamed = yield* Effect.flip(vault.search({}));
    assert.strictEqual(
      unnamed.reason,
      "This machine has 2 1Password providers; pass `provider`: 1Password Personal (1password), Business (business).",
    );
  }).pipe(Effect.provide(layer));
});
