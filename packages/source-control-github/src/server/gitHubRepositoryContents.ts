import {
  RepositoryContentsError,
  type RepositoryContents,
  type RepositoryContentsFailure,
} from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as GitHubRest from "./GitHubRest.ts";
import type { GitHubApiError } from "./GitHubRequestPolicy.ts";

const COMMIT_SHA = /^[0-9a-f]{40}$/;
const NAME_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const BRANCH = /^(?!.*\.\.)(?!\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;

/** `repos/owner/name`, or undefined for anything that is not exactly one owner and one name. */
const repositoryApiPath = (repository: string): string | undefined => {
  const parts = repository.split("/");
  return parts.length === 2 && parts.every((part) => NAME_SEGMENT.test(part))
    ? `repos/${parts.map(encodeURIComponent).join("/")}`
    : undefined;
};

const failureOf = (error: GitHubApiError): RepositoryContentsFailure => {
  switch (error._tag) {
    case "GitHubApiNotFoundError":
      return "not-found";
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return "rate-limited";
    case "GitHubApiAuthenticationError":
    case "GitHubAppSessionError":
      return "unauthorized";
    case "GitHubApiResponseError":
      return error.status === 403 ? "unauthorized" : error.status === 422 ? "invalid" : "failed";
    case "GitHubApiRequestError":
      return "failed";
    default:
      // Every credential failure: none saved, host turned off, `gh` unavailable.
      return "unauthorized";
  }
};

const fail = (reason: RepositoryContentsFailure, cause?: unknown) =>
  new RepositoryContentsError({ reason, ...(cause === undefined ? {} : { cause }) });

const TreeResponse = Schema.fromJsonString(
  Schema.Struct({
    truncated: Schema.Boolean,
    tree: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        type: Schema.String,
        sha: Schema.String,
        size: Schema.optional(Schema.Number),
      }),
    ),
  }),
);
const decodeTree = Schema.decodeUnknownOption(TreeResponse);
const ShaResponse = Schema.fromJsonString(Schema.Struct({ sha: Schema.String }));
const decodeSha = Schema.decodeUnknownOption(ShaResponse);
const CommitResponse = Schema.fromJsonString(
  Schema.Struct({ sha: Schema.String, tree: Schema.Struct({ sha: Schema.String }) }),
);
const decodeCommit = Schema.decodeUnknownOption(CommitResponse);
const PullResponse = Schema.fromJsonString(
  Schema.Struct({ html_url: Schema.String, number: Schema.Number }),
);
const decodePull = Schema.decodeUnknownOption(PullResponse);

const readSha = (body: string) => {
  const sha = decodeSha(body);
  return sha._tag === "Some" && COMMIT_SHA.test(sha.value.sha) ? sha.value.sha : undefined;
};

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;

  const call = (input: GitHubRest.GitHubRestInput) =>
    api.rest(input).pipe(Effect.mapError((error) => fail(failureOf(error), error)));

  const pathOf = (repository: string) => {
    const path = repositoryApiPath(repository);
    return path === undefined ? Effect.fail(fail("invalid")) : Effect.succeed(path);
  };

  const resolveCommit: RepositoryContents["resolveCommit"] = Effect.fn(
    "GitHubRepositoryContents.resolveCommit",
  )(function* (host, repository, ref) {
    const repo = yield* pathOf(repository);
    if (!BRANCH.test(ref)) return yield* fail("invalid");
    const response = yield* call({
      host,
      operation: "playbookResolveCommit",
      accept: "application/vnd.github.sha",
      path: `${repo}/commits/${ref.split("/").map(encodeURIComponent).join("/")}`,
      maxResponseBytes: 256,
    });
    const sha = response.body.trim();
    return COMMIT_SHA.test(sha) ? sha : yield* fail("failed");
  });

  const listTree: RepositoryContents["listTree"] = Effect.fn("GitHubRepositoryContents.listTree")(
    function* (host, repository, commit, maxEntries) {
      const repo = yield* pathOf(repository);
      if (!COMMIT_SHA.test(commit)) return yield* fail("invalid");
      const response = yield* call({
        host,
        operation: "playbookListTree",
        path: `${repo}/git/trees/${commit}?recursive=1`,
        // About 200 bytes of JSON per entry.
        maxResponseBytes: Math.max(64_000, maxEntries * 400),
      });
      if (response.truncated) return yield* fail("too-large");
      const tree = decodeTree(response.body);
      if (tree._tag === "None") return yield* fail("failed");
      if (tree.value.truncated) return yield* fail("too-large");
      const blobs = tree.value.tree.filter((entry) => entry.type === "blob");
      if (blobs.length > maxEntries) return yield* fail("too-large");
      return blobs.map((entry) => ({ path: entry.path, sha: entry.sha, size: entry.size ?? 0 }));
    },
  );

  const readBlob: RepositoryContents["readBlob"] = Effect.fn("GitHubRepositoryContents.readBlob")(
    function* (host, repository, blobSha, maxBytes) {
      const repo = yield* pathOf(repository);
      if (!COMMIT_SHA.test(blobSha)) return yield* fail("invalid");
      const response = yield* call({
        host,
        operation: "playbookReadBlob",
        accept: "application/vnd.github.raw+json",
        path: `${repo}/git/blobs/${blobSha}`,
        maxResponseBytes: maxBytes,
      });
      if (response.truncated) return yield* fail("too-large");
      if (response.invalidUtf8 || response.body.includes("\0")) return yield* fail("binary");
      return response.body;
    },
  );

  const proposeChange: RepositoryContents["proposeChange"] = Effect.fn(
    "GitHubRepositoryContents.proposeChange",
  )(function* (host, repository, proposal) {
    const repo = yield* pathOf(repository);
    if (
      !COMMIT_SHA.test(proposal.baseCommit) ||
      !BRANCH.test(proposal.branch) ||
      !BRANCH.test(proposal.baseBranch) ||
      proposal.files.length === 0
    ) {
      return yield* fail("invalid");
    }
    const base = decodeCommit(
      (yield* call({
        host,
        operation: "playbookReadCommit",
        path: `${repo}/git/commits/${proposal.baseCommit}`,
        maxResponseBytes: 64_000,
      })).body,
    );
    if (base._tag === "None") return yield* fail("failed");
    const tree = readSha(
      (yield* call({
        host,
        operation: "playbookCreateTree",
        method: "POST",
        path: `${repo}/git/trees`,
        body: {
          base_tree: base.value.tree.sha,
          tree: proposal.files.map((file) => ({
            path: file.path,
            mode: "100644",
            type: "blob",
            content: file.content,
          })),
        },
        maxResponseBytes: 1_000_000,
      })).body,
    );
    if (tree === undefined) return yield* fail("failed");
    const commit = readSha(
      (yield* call({
        host,
        operation: "playbookCreateCommit",
        method: "POST",
        path: `${repo}/git/commits`,
        body: { message: proposal.message, tree, parents: [proposal.baseCommit] },
        maxResponseBytes: 64_000,
      })).body,
    );
    if (commit === undefined) return yield* fail("failed");
    yield* call({
      host,
      operation: "playbookCreateBranch",
      method: "POST",
      path: `${repo}/git/refs`,
      body: { ref: `refs/heads/${proposal.branch}`, sha: commit },
      maxResponseBytes: 64_000,
    });
    const pull = decodePull(
      (yield* call({
        host,
        operation: "playbookOpenPullRequest",
        method: "POST",
        path: `${repo}/pulls`,
        body: {
          title: proposal.title,
          head: proposal.branch,
          base: proposal.baseBranch,
          body: proposal.body,
        },
        maxResponseBytes: 256_000,
      })).body,
    );
    if (pull._tag === "None") return yield* fail("failed");
    return { url: pull.value.html_url, number: pull.value.number };
  });

  return { resolveCommit, listTree, readBlob, proposeChange } satisfies RepositoryContents;
});
