// oxlint-disable effecttsgo/node-builtin-import -- the fake `op` reads the template the code wrote.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as NodeFS from "node:fs";

import {
  OnePasswordAccount,
  OnePasswordServiceAccountToken,
  type OnePasswordSecretProviderConfig,
} from "../shared/definition.ts";
import { readItemField, saveItem, searchItems } from "./items.ts";

const encoder = new TextEncoder();
const app: OnePasswordSecretProviderConfig = {
  account: OnePasswordAccount.make("my.1password.com"),
};
const serviceAccount: OnePasswordSecretProviderConfig = {
  serviceAccountToken: OnePasswordServiceAccountToken.make("ops_token"),
};

interface Invocation {
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, unknown>> | undefined;
  /** The JSON template a create or edit was handed, read while the call ran. */
  readonly template?: unknown;
}

type Answer = { readonly stdout?: string; readonly stderr?: string; readonly code?: number };

/** A fake `op` that answers by subcommand; `answer` gets the args after `--cache=false`. */
function fakeOp(answer: (args: ReadonlyArray<string>) => Answer) {
  const invocations: Array<Invocation> = [];
  const layer = Layer.mergeAll(
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) =>
        Effect.sync(() => {
          const { args, options } = command as unknown as {
            readonly args: ReadonlyArray<string>;
            readonly options: { readonly env?: Record<string, unknown> };
          };
          const templateArg = args.find((arg) => arg.startsWith("--template="));
          invocations.push({
            args,
            env: options.env,
            ...(templateArg === undefined
              ? {}
              : {
                  template: JSON.parse(
                    NodeFS.readFileSync(templateArg.slice("--template=".length), "utf8"),
                  ),
                }),
          });
          const result = answer(args.slice(1));
          const exitCode = Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0));
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode,
            exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(encoder.encode(result.stdout ?? "")),
            stderr: Stream.make(encoder.encode(result.stderr ?? "")),
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      ),
    ),
    NodeFileSystem.layer,
    NodeCrypto.layer,
  );
  return { layer, invocations };
}

const vaults = [
  { id: "v-personal", name: "Personal" },
  { id: "v-work", name: "Work" },
];
const listed = [
  {
    id: "i-github",
    title: "GitHub",
    category: "LOGIN",
    vault: { id: "v-personal", name: "Personal" },
    additional_information: "austin",
    urls: [{ href: "https://github.com", primary: true }],
    updated_at: "2026-12-01T00:00:00Z",
  },
  {
    id: "i-gitlab",
    title: "GitLab work",
    category: "LOGIN",
    vault: { id: "v-work", name: "Work" },
    additional_information: "austin@work",
    urls: [{ href: "https://gitlab.example.com" }],
    updated_at: "2026-12-10T00:00:00Z",
  },
  {
    id: "i-openai",
    title: "OpenAI",
    category: "API_CREDENTIAL",
    vault: { id: "v-work", name: "Work" },
    updated_at: "2026-11-01T00:00:00Z",
  },
];
const githubItem = {
  ...listed[0],
  fields: [
    { id: "username", type: "STRING", purpose: "USERNAME", label: "username", value: "austin" },
    {
      id: "password",
      type: "CONCEALED",
      purpose: "PASSWORD",
      label: "password",
      value: "hunter2",
      reference: "op://Personal/GitHub/password",
    },
    { id: "notesPlain", type: "STRING", purpose: "NOTES", label: "notesPlain", value: "" },
    {
      id: "totp",
      type: "OTP",
      label: "one-time password",
      value: "otpauth://totp/x",
      totp: "123456",
    },
  ],
};

const opAnswers =
  (extra: (args: ReadonlyArray<string>) => Answer | undefined = () => undefined) =>
  (args: ReadonlyArray<string>): Answer => {
    const custom = extra(args);
    if (custom !== undefined) return custom;
    if (args[0] === "vault" && args[1] === "list") return { stdout: JSON.stringify(vaults) };
    if (args[0] === "item" && args[1] === "list") {
      const vault = args.find((arg) => arg.startsWith("--vault="))?.slice("--vault=".length);
      return {
        stdout: JSON.stringify(
          vault === undefined ? listed : listed.filter((item) => item.vault.id === vault),
        ),
      };
    }
    if (args[0] === "item" && args[1] === "get") return { stdout: JSON.stringify(githubItem) };
    return { code: 1, stderr: `[ERROR] 2026/12/19 18:00:00 unexpected ${args.join(" ")}` };
  };

describe("1Password items", () => {
  it.effect("ranks a title match first and never lists values", () => {
    const op = fakeOp(opAnswers());
    return Effect.gen(function* () {
      const found = yield* searchItems(app, { query: "git", limit: 10 });
      assert.deepStrictEqual(
        found.items.map((item) => item.id),
        ["i-github", "i-gitlab"],
      );
      assert.deepStrictEqual(found.items[0], {
        id: "i-github",
        title: "GitHub",
        category: "LOGIN",
        vault: { id: "v-personal", name: "Personal" },
        detail: "austin",
        urls: ["https://github.com"],
      });
      // An app sign-in lists every vault's items in one call and names its account.
      assert.deepStrictEqual(op.invocations[1]?.args, [
        "--cache=false",
        "item",
        "list",
        "--account=my.1password.com",
        "--format=json",
      ]);
    }).pipe(Effect.provide(op.layer));
  });

  it.effect("lists a service account's vaults one by one, with the token only in env", () => {
    const op = fakeOp(opAnswers());
    return Effect.gen(function* () {
      const found = yield* searchItems(serviceAccount, { limit: 10 });
      // No query: most recently changed first.
      assert.deepStrictEqual(
        found.items.map((item) => item.id),
        ["i-gitlab", "i-github", "i-openai"],
      );
      assert.deepStrictEqual(
        op.invocations.map((invocation) => invocation.args.slice(1)),
        [
          ["vault", "list", "--format=json"],
          ["item", "list", "--format=json", "--vault=v-personal"],
          ["item", "list", "--format=json", "--vault=v-work"],
        ],
      );
      for (const invocation of op.invocations) {
        assert.isFalse(invocation.args.some((arg) => arg.includes("ops_token")));
        const token = invocation.env?.OP_SERVICE_ACCOUNT_TOKEN;
        assert.isTrue(Redacted.isRedacted(token));
        assert.strictEqual(Redacted.value(token as Redacted.Redacted<string>), "ops_token");
      }
    }).pipe(Effect.provide(op.layer));
  });

  it.effect("matches every word of a query, and websites too", () => {
    const op = fakeOp(opAnswers());
    return Effect.gen(function* () {
      const ids = (query: string) =>
        searchItems(app, { query, limit: 10 }).pipe(
          Effect.map((found) => found.items.map((item) => item.id)),
        );
      assert.deepStrictEqual(yield* ids("gitlab missing"), []);
      assert.deepStrictEqual(yield* ids("gitlab.example.com"), ["i-gitlab"]);
      assert.deepStrictEqual(yield* ids("work austin"), ["i-gitlab"]);
    }).pipe(Effect.provide(op.layer));
  });

  it.effect("reads the password by default, the one-time code by name", () => {
    const op = fakeOp(opAnswers());
    return Effect.gen(function* () {
      const read = yield* readItemField(app, { item: "github" });
      assert.strictEqual(read.value, "hunter2");
      assert.strictEqual(read.field.label, "password");
      assert.strictEqual(read.field.reference, "op://Personal/GitHub/password");
      // Fields come back without values, and empty notes are left out.
      assert.deepStrictEqual(
        read.fields.map((field) => field.label),
        ["username", "password", "one-time password"],
      );
      assert.isFalse(JSON.stringify(read.fields).includes("hunter2"));
      assert.deepStrictEqual(op.invocations.at(-1)?.args.slice(1), [
        "item",
        "get",
        "--account=my.1password.com",
        "i-github",
        "--vault=v-personal",
        "--format=json",
      ]);

      const otp = yield* readItemField(app, { item: "i-github", field: "otp" });
      assert.strictEqual(otp.value, "123456");
    }).pipe(Effect.provide(op.layer));
  });

  it.effect("names close matches and fields when a read misses", () => {
    const op = fakeOp(opAnswers());
    return Effect.gen(function* () {
      const missing = yield* Effect.flip(readItemField(serviceAccount, { item: "Git" }));
      assert.strictEqual(missing.reason, "not_found");
      assert.match(missing.detail, /Close matches: "GitHub" \(i-github\)/);
      assert.match(missing.detail, /never Personal or Private/);

      const noField = yield* Effect.flip(
        readItemField(app, { item: "GitHub", field: "recovery codes" }),
      );
      assert.strictEqual(noField.reason, "no_field");
      assert.match(noField.detail, /Its fields are: username, password, one-time password/);
    }).pipe(Effect.provide(op.layer));
  });

  it.effect("tells a locked app apart from a missing CLI", () => {
    const locked = fakeOp(() => ({
      code: 1,
      stderr: "[ERROR] 2026/12/19 18:00:00 authorization prompt dismissed, please try again",
    }));
    return Effect.gen(function* () {
      const error = yield* Effect.flip(searchItems(app, { limit: 10 }));
      assert.strictEqual(error.reason, "locked");
      assert.match(error.detail, /Integrate with 1Password CLI/);
    }).pipe(Effect.provide(locked.layer));
  });

  it.effect("says when a service account token is mistyped or revoked", () => {
    // What op 2.44 prints for a well-formed token 1Password no longer accepts.
    const revoked = fakeOp(() => ({
      code: 1,
      stderr:
        "[ERROR] 2026/12/19 18:40:36 Signin credentials are not compatible with the provided user auth from server",
    }));
    return Effect.gen(function* () {
      const error = yield* Effect.flip(searchItems(serviceAccount, { limit: 10 }));
      assert.strictEqual(error.reason, "locked");
      assert.match(error.detail, /did not accept the service account token/);
      assert.match(error.detail, /Settings → Secrets/);
    }).pipe(Effect.provide(revoked.layer));
  });

  it.effect("creates an item from a template, never a command-line secret", () => {
    const created = {
      id: "i-new",
      title: "Stripe",
      category: "LOGIN",
      vault: { id: "v-work", name: "Work" },
      fields: [
        {
          id: "password",
          type: "CONCEALED",
          purpose: "PASSWORD",
          label: "password",
          reference: "op://Work/Stripe/password",
        },
      ],
    };
    const op = fakeOp(
      opAnswers((args) =>
        args[0] === "item" && args[1] === "create"
          ? { stdout: JSON.stringify(created) }
          : undefined,
      ),
    );
    return Effect.gen(function* () {
      const saved = yield* saveItem(serviceAccount, {
        title: "Stripe",
        vault: "work",
        category: "login",
        username: "ops@example.com",
        url: "https://stripe.com",
        secret: "sk_live_secret",
      });
      assert.deepStrictEqual(saved, {
        item: {
          id: "i-new",
          title: "Stripe",
          category: "LOGIN",
          vault: { id: "v-work", name: "Work" },
          urls: [],
        },
        created: true,
        reference: "op://Work/Stripe/password",
      });
      const create = op.invocations.at(-1)!;
      assert.isFalse(create.args.some((arg) => arg.includes("sk_live_secret")));
      assert.isTrue(create.args.includes("--vault=v-work"));
      assert.isTrue(create.args.includes("--url=https://stripe.com"));
      assert.deepStrictEqual(create.template, {
        title: "Stripe",
        category: "LOGIN",
        fields: [
          {
            id: "username",
            type: "STRING",
            purpose: "USERNAME",
            label: "username",
            value: "ops@example.com",
          },
          {
            id: "password",
            type: "CONCEALED",
            purpose: "PASSWORD",
            label: "password",
            value: "sk_live_secret",
          },
        ],
      });
    }).pipe(Effect.provide(op.layer));
  });

  it.effect("asks a service account with several vaults which one to save to", () => {
    const op = fakeOp(opAnswers());
    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        saveItem(serviceAccount, { title: "X", category: "login", secret: "s" }),
      );
      assert.strictEqual(error.reason, "vault_required");
      assert.match(error.detail, /Personal, Work/);
    }).pipe(Effect.provide(op.layer));
  });

  it.effect("edits only the fields asked for, never through a template that drops passkeys", () => {
    const op = fakeOp(
      opAnswers((args) =>
        args[0] === "item" && args[1] === "edit"
          ? { stdout: JSON.stringify(githubItem) }
          : undefined,
      ),
    );
    const editArgs = () => op.invocations.at(-1)!.args.slice(1);
    return Effect.gen(function* () {
      const saved = yield* saveItem(app, {
        item: "GitHub",
        category: "login",
        secret: "new=pass",
        notes: "rotated",
      });
      assert.strictEqual(saved.reference, "op://Personal/GitHub/password");
      assert.deepStrictEqual(editArgs(), [
        "item",
        "edit",
        "--account=my.1password.com",
        "i-github",
        "--vault=v-personal",
        "--format=json",
        "password=new=pass",
        "notesPlain=rotated",
      ]);
      assert.isUndefined(op.invocations.at(-1)!.template);

      yield* saveItem(app, {
        item: "i-github",
        category: "login",
        generate: { length: 40, symbols: false },
      });
      assert.deepStrictEqual(editArgs().slice(3), [
        "i-github",
        "--vault=v-personal",
        "--format=json",
        "--generate-password=letters,digits,40",
      ]);
    }).pipe(Effect.provide(op.layer));
  });

  it.effect("names a field in a section, and returns an API credential's reference", () => {
    const apiItem = {
      ...listed[2],
      fields: [
        {
          id: "credential",
          type: "CONCEALED",
          label: "credential",
          value: "sk-old",
          reference: "op://Work/OpenAI/credential",
        },
        {
          id: "abc",
          type: "STRING",
          label: "user.name",
          section: { id: "s1", label: "Account" },
          purpose: "USERNAME",
        },
      ],
    };
    const op = fakeOp(
      opAnswers((args) =>
        args[0] === "item" && (args[1] === "get" || args[1] === "edit")
          ? { stdout: JSON.stringify(apiItem) }
          : undefined,
      ),
    );
    return Effect.gen(function* () {
      // A title-only edit still finds the credential to hand back its reference.
      const renamed = yield* saveItem(serviceAccount, {
        item: "OpenAI",
        category: "api_credential",
        title: "OpenAI prod",
      });
      assert.strictEqual(renamed.reference, "op://Work/OpenAI/credential");
      assert.isFalse(op.invocations.some((invocation) => invocation.args.includes("get")));

      yield* saveItem(serviceAccount, {
        item: "OpenAI",
        category: "api_credential",
        username: "bot",
        secret: "sk-new",
      });
      assert.deepStrictEqual(op.invocations.at(-1)!.args.slice(-2), [
        "Account.user\\.name=bot",
        "credential=sk-new",
      ]);
    }).pipe(Effect.provide(op.layer));
  });
});
