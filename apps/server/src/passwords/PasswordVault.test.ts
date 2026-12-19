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
import { SECRET_REDACTED } from "../settingsSecrets.ts";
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
  // Not usable: its token never reached this machine's secret store.
  [SecretProviderId.make("work")]: {
    kind: SecretProviderKind.make("one_password"),
    label: "Old work",
    config: { serviceAccountToken: SECRET_REDACTED },
  },
  [SecretProviderId.make("team")]: appSignIn("Work", "team.1password.com"),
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

    // The id it used comes back, for follow-ups that must not depend on a name.
    assert.strictEqual((yield* vault.search({ provider: "Business" })).provider, "business");

    const listed = "1Password Personal (1password), Business (business), Work (team)";
    const unknown = yield* Effect.flip(vault.search({ provider: "Nope" }));
    assert.strictEqual(unknown.reason, `No 1Password provider "Nope" here. Providers: ${listed}.`);
    const unnamed = yield* Effect.flip(vault.search({}));
    assert.strictEqual(
      unnamed.reason,
      `This machine has 3 1Password providers; pass \`provider\`: ${listed}.`,
    );

    // An exact id that is not usable fails, rather than reaching "Work" (team) by name.
    const calls = accounts.length;
    const retired = yield* Effect.flip(vault.search({ provider: "work" }));
    assert.strictEqual(
      retired.reason,
      'The 1Password provider "Old work" (work) is not usable on this machine; ask the user to fix it in Settings → Secrets.',
    );
    // "Work" is that provider's id in another case and team's name: ask, never pick one.
    const both = yield* Effect.flip(vault.search({ provider: "Work" }));
    assert.strictEqual(
      both.reason,
      `Several 1Password providers are called "Work"; pass the id: ${listed}.`,
    );
    assert.strictEqual(accounts.length, calls, "no refused call ran op");
  }).pipe(Effect.provide(layer));
});
