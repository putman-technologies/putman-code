import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import * as ForgejoCli from "./ForgejoCli.ts";
import * as ForgejoRepositoryContents from "./forgejoRepositoryContents.ts";

const HOST = "git.example.com";
const REPO = "example/playbook";
const COMMIT = "1".repeat(40);
const BLOB = "2".repeat(40);

const isForgejoCliError = Schema.is(ForgejoCli.ForgejoCliError);

const failure = (fields: Partial<ForgejoCli.ForgejoCliError> = {}) =>
  new ForgejoCli.ForgejoCliError({
    command: "fj",
    cwd: "/",
    detail: "secret host text",
    ...(fields.reason === undefined ? {} : { reason: fields.reason }),
    ...(fields.httpStatus === undefined ? {} : { httpStatus: fields.httpStatus }),
  });

const contentsWith = (
  reply: (input: ForgejoCli.ForgejoApiInput) => unknown | ForgejoCli.ForgejoCliError,
) => {
  const requests: Array<ForgejoCli.ForgejoApiInput> = [];
  const unused = () => Effect.die("unused");
  const cli = Layer.succeed(ForgejoCli.ForgejoCli, {
    execute: unused,
    resolveRepository: unused,
    api: (input) => {
      requests.push(input);
      const answer = reply(input);
      return isForgejoCliError(answer)
        ? Effect.fail(answer)
        : Effect.succeed({
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: JSON.stringify(answer),
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          });
    },
  });
  return { requests, contents: ForgejoRepositoryContents.make.pipe(Effect.provide(cli)) };
};

const blobOf = (bytes: Uint8Array) => ({
  encoding: "base64",
  size: bytes.length,
  content: Base64.encode(bytes),
});

describe("ForgejoRepositoryContents", () => {
  it.effect("resolves a ref on the named server and refuses anything else", () =>
    Effect.gen(function* () {
      const { requests, contents } = contentsWith(() => [{ sha: COMMIT }]);
      const reader = yield* contents;
      assert.strictEqual(yield* reader.resolveCommit(HOST, REPO, "release/v1"), COMMIT);
      assert.strictEqual(requests[0]!.repository, `https://${HOST}/${REPO}`);
      assert.include(requests[0]!.path, "repos/example/playbook/commits?sha=release%2Fv1&limit=1");
      for (const [host, repository, ref] of [
        [HOST, "example/playbook/extra", "main"],
        [HOST, "example/..", "main"],
        [`user@${HOST}`, REPO, "main"],
        [`${HOST}/mount`, REPO, "main"],
        [HOST, REPO, "../main"],
      ] as const) {
        const error = yield* Effect.flip(reader.resolveCommit(host, repository, ref));
        assert.strictEqual(error.reason, "invalid");
      }
      assert.strictEqual(requests.length, 1);
    }),
  );

  it.effect("follows every page of the file list and stops at the limit", () =>
    Effect.gen(function* () {
      const { requests, contents } = contentsWith((input) => {
        const last = input.path.endsWith("page=2");
        return {
          truncated: !last,
          tree: last
            ? [{ path: "prompts/a/b.md", type: "blob", sha: BLOB, size: 7 }]
            : [
                { path: "prompts", type: "tree", sha: "3".repeat(40) },
                { path: "catalog.json", type: "blob", sha: BLOB, size: 12 },
              ],
        };
      });
      const reader = yield* contents;
      assert.deepStrictEqual(yield* reader.listTree(HOST, REPO, COMMIT, 10), [
        { path: "catalog.json", sha: BLOB, size: 12 },
        { path: "prompts/a/b.md", sha: BLOB, size: 7 },
      ]);
      assert.strictEqual(requests.length, 2);
      assert.strictEqual(
        (yield* Effect.flip(reader.listTree(HOST, REPO, COMMIT, 1))).reason,
        "too-large",
      );
      const endless = yield* contentsWith(() => ({ truncated: true, tree: [] })).contents;
      assert.strictEqual(
        (yield* Effect.flip(endless.listTree(HOST, REPO, COMMIT, 10))).reason,
        "too-large",
      );
    }),
  );

  it.effect("reads whole UTF-8 blobs within the size limit only", () =>
    Effect.gen(function* () {
      const text = "# Prompt – é";
      const bytes = new TextEncoder().encode(text);
      const reader = yield* contentsWith(() => blobOf(bytes)).contents;
      assert.strictEqual(yield* reader.readBlob(HOST, REPO, BLOB, 100), text);
      const reasonOf = (reply: unknown, limit = 100) =>
        contentsWith(() => reply).contents.pipe(
          Effect.flatMap((contents) => Effect.flip(contents.readBlob(HOST, REPO, BLOB, limit))),
          Effect.map((error) => error.reason),
        );
      assert.strictEqual(yield* reasonOf(blobOf(bytes), 4), "too-large");
      assert.strictEqual(yield* reasonOf(blobOf(new Uint8Array([0xff, 0xfe]))), "binary");
      assert.strictEqual(yield* reasonOf(blobOf(new Uint8Array([97, 0, 98]))), "binary");
      assert.strictEqual(yield* reasonOf({ ...blobOf(bytes), content: "" }), "failed");
    }),
  );

  it.effect("maps refusals without carrying their text", () =>
    Effect.gen(function* () {
      const reasons: Array<string> = [];
      for (const error of [
        failure({ reason: "not-found" }),
        failure({ reason: "authentication" }),
        failure({ reason: "missing-cli" }),
        failure({ reason: "rate-limit" }),
        failure({ httpStatus: 422 }),
        failure({ httpStatus: 500 }),
      ]) {
        const reader = yield* contentsWith(() => error).contents;
        const refused = yield* Effect.flip(reader.resolveCommit(HOST, REPO, "main"));
        reasons.push(refused.reason);
        assert.notInclude(refused.message, "secret");
      }
      assert.deepStrictEqual(reasons, [
        "not-found",
        "unauthorized",
        "unauthorized",
        "rate-limited",
        "invalid",
        "failed",
      ]);
    }),
  );

  it.effect("proposes a change in one commit tied to the blobs it was made against", () =>
    Effect.gen(function* () {
      const { requests, contents } = contentsWith((input) =>
        input.path.includes("/git/trees/")
          ? { truncated: false, tree: [{ path: "catalog.json", type: "blob", sha: BLOB, size: 2 }] }
          : input.path.endsWith("/pulls")
            ? { html_url: `https://${HOST}/${REPO}/pulls/9`, number: 9 }
            : {},
      );
      const reader = yield* contents;
      const opened = yield* reader.proposeChange(HOST, REPO, {
        baseBranch: "main",
        baseCommit: COMMIT,
        branch: "playbook/approve-sec-01",
        message: "Approve SEC-01",
        title: "Approve SEC-01",
        body: "Reviewed.",
        files: [
          { path: "catalog.json", content: "{}" },
          { path: "prompts/a/new.md", content: "é" },
        ],
      });
      assert.deepStrictEqual(opened, { url: `https://${HOST}/${REPO}/pulls/9`, number: 9 });
      assert.deepStrictEqual(requests[1]!.body, {
        branch: "main",
        new_branch: "playbook/approve-sec-01",
        message: "Approve SEC-01",
        files: [
          {
            operation: "update",
            path: "catalog.json",
            content: Base64.encode("{}"),
            sha: BLOB,
          },
          {
            operation: "create",
            path: "prompts/a/new.md",
            content: Base64.encode("é"),
          },
        ],
      });
    }),
  );
});
