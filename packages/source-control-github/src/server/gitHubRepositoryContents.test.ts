import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubRepositoryContents from "./gitHubRepositoryContents.ts";
import {
  GitHubApiAuthenticationError,
  GitHubApiNotFoundError,
  GitHubApiResponseError,
  type GitHubApiError,
} from "./GitHubRequestPolicy.ts";

const COMMIT = "1".repeat(40);
const BLOB = "2".repeat(40);

type Reply = Partial<GitHubRest.GitHubRestResponse> | GitHubApiError;

/** The REST boundary: records each request and answers from `reply`. */
const contentsWith = (reply: (input: GitHubRest.GitHubRestInput) => Reply) => {
  const requests: Array<GitHubRest.GitHubRestInput> = [];
  const rest = Layer.succeed(
    GitHubRest.GitHubRest,
    GitHubRest.GitHubRest.of({
      rest: (input: GitHubRest.GitHubRestInput) => {
        requests.push(input);
        const answer = reply(input);
        return "_tag" in answer
          ? Effect.fail(answer)
          : Effect.succeed({
              status: 200,
              headers: {},
              body: "",
              truncated: false,
              invalidUtf8: false,
              ...answer,
            });
      },
      credential: () => Effect.die("unused"),
      appCredential: () => Effect.die("unused"),
    } as unknown as GitHubRest.GitHubRest["Service"]),
  );
  return { requests, contents: GitHubRepositoryContents.make.pipe(Effect.provide(rest)) };
};

describe("GitHubRepositoryContents", () => {
  it.effect("resolves a ref to a commit and refuses anything that is not one repository", () =>
    Effect.gen(function* () {
      const { requests, contents } = contentsWith(() => ({ body: `${COMMIT}\n` }));
      const reader = yield* contents;
      assert.strictEqual(
        yield* reader.resolveCommit("github.com", "example/playbook", "release/v1"),
        COMMIT,
      );
      assert.strictEqual(requests[0]!.path, "repos/example/playbook/commits/release/v1");
      assert.strictEqual(requests[0]!.accept, "application/vnd.github.sha");
      for (const repository of ["example", "example/playbook/extra", "../x/y", "example/.."]) {
        const error = yield* Effect.flip(reader.resolveCommit("github.com", repository, "main"));
        assert.strictEqual(error.reason, "invalid");
      }
      const badRef = yield* Effect.flip(
        reader.resolveCommit("github.com", "example/playbook", "../main"),
      );
      assert.strictEqual(badRef.reason, "invalid");
      assert.strictEqual(requests.length, 1);
    }),
  );

  it.effect("lists only files, and refuses a cut-off or oversized tree", () =>
    Effect.gen(function* () {
      const tree = (truncated: boolean) =>
        JSON.stringify({
          truncated,
          tree: [
            { path: "prompts", type: "tree", sha: "3".repeat(40) },
            { path: "catalog.json", type: "blob", sha: BLOB, size: 12 },
            { path: "prompts/a/b.md", type: "blob", sha: BLOB, size: 7 },
          ],
        });
      const reader = yield* contentsWith(() => ({ body: tree(false) })).contents;
      assert.deepStrictEqual(yield* reader.listTree("github.com", "example/playbook", COMMIT, 10), [
        { path: "catalog.json", sha: BLOB, size: 12 },
        { path: "prompts/a/b.md", sha: BLOB, size: 7 },
      ]);
      assert.strictEqual(
        (yield* Effect.flip(reader.listTree("github.com", "example/playbook", COMMIT, 1))).reason,
        "too-large",
      );
      const cut = yield* contentsWith(() => ({ body: tree(true) })).contents;
      assert.strictEqual(
        (yield* Effect.flip(cut.listTree("github.com", "example/playbook", COMMIT, 10))).reason,
        "too-large",
      );
      assert.strictEqual(
        (yield* Effect.flip(reader.listTree("github.com", "example/playbook", "main", 10))).reason,
        "invalid",
      );
    }),
  );

  it.effect("reads text blobs within the size limit only", () =>
    Effect.gen(function* () {
      const ok = contentsWith(() => ({ body: "# Prompt" }));
      assert.strictEqual(
        yield* (yield* ok.contents).readBlob("github.com", "example/playbook", BLOB, 100),
        "# Prompt",
      );
      assert.strictEqual(ok.requests[0]!.maxResponseBytes, 100);
      const big = yield* contentsWith(() => ({ truncated: true })).contents;
      assert.strictEqual(
        (yield* Effect.flip(big.readBlob("github.com", "example/playbook", BLOB, 100))).reason,
        "too-large",
      );
      const binary = yield* contentsWith(() => ({ body: "a\0b" })).contents;
      assert.strictEqual(
        (yield* Effect.flip(binary.readBlob("github.com", "example/playbook", BLOB, 100))).reason,
        "binary",
      );
    }),
  );

  it.effect("maps GitHub's refusals without carrying their text", () =>
    Effect.gen(function* () {
      const reasons: Array<string> = [];
      for (const error of [
        new GitHubApiNotFoundError({ host: "github.com", operation: "x" }),
        new GitHubApiAuthenticationError({ host: "github.com", operation: "x" }),
        new GitHubApiResponseError({ host: "github.com", operation: "x", status: 403 }),
        new GitHubApiResponseError({ host: "github.com", operation: "x", status: 500 }),
      ]) {
        const reader = yield* contentsWith(() => error).contents;
        const failure = yield* Effect.flip(
          reader.resolveCommit("github.com", "example/playbook", "main"),
        );
        reasons.push(failure.reason);
        assert.notInclude(failure.message, "github.com");
      }
      assert.deepStrictEqual(reasons, ["not-found", "unauthorized", "unauthorized", "failed"]);
    }),
  );

  it.effect("proposes a change as a new branch and pull request from the pinned commit", () =>
    Effect.gen(function* () {
      const { requests, contents } = contentsWith((input) => {
        switch (input.operation) {
          case "playbookReadCommit":
            return { body: JSON.stringify({ sha: COMMIT, tree: { sha: "4".repeat(40) } }) };
          case "playbookCreateTree":
            return { body: JSON.stringify({ sha: "5".repeat(40) }) };
          case "playbookCreateCommit":
            return { body: JSON.stringify({ sha: "6".repeat(40) }) };
          case "playbookOpenPullRequest":
            return {
              body: JSON.stringify({
                html_url: "https://github.com/example/playbook/pull/9",
                number: 9,
              }),
            };
          default:
            return { body: "{}" };
        }
      });
      const reader = yield* contents;
      const opened = yield* reader.proposeChange("github.com", "example/playbook", {
        baseBranch: "main",
        baseCommit: COMMIT,
        branch: "playbook/approve-sec-01-20261225120000",
        message: "Approve SEC-01",
        title: "Approve SEC-01",
        body: "Reviewed.",
        files: [{ path: "catalog.json", content: "{}\n" }],
      });
      assert.deepStrictEqual(opened, {
        url: "https://github.com/example/playbook/pull/9",
        number: 9,
      });
      assert.deepStrictEqual(
        requests.map((request) => [request.method ?? "GET", request.path]),
        [
          ["GET", `repos/example/playbook/git/commits/${COMMIT}`],
          ["POST", "repos/example/playbook/git/trees"],
          ["POST", "repos/example/playbook/git/commits"],
          ["POST", "repos/example/playbook/git/refs"],
          ["POST", "repos/example/playbook/pulls"],
        ],
      );
      assert.deepStrictEqual(requests[1]!.body, {
        base_tree: "4".repeat(40),
        tree: [{ path: "catalog.json", mode: "100644", type: "blob", content: "{}\n" }],
      });
      assert.deepStrictEqual(requests[2]!.body, {
        message: "Approve SEC-01",
        tree: "5".repeat(40),
        parents: [COMMIT],
      });
      assert.deepStrictEqual(requests[3]!.body, {
        ref: "refs/heads/playbook/approve-sec-01-20261225120000",
        sha: "6".repeat(40),
      });
      const refused = yield* Effect.flip(
        reader.proposeChange("github.com", "example/playbook", {
          baseBranch: "main",
          baseCommit: COMMIT,
          branch: "bad..branch",
          message: "x",
          title: "x",
          body: "x",
          files: [{ path: "catalog.json", content: "{}" }],
        }),
      );
      assert.strictEqual(refused.reason, "invalid");
      assert.strictEqual(requests.length, 5);
    }),
  );
});
