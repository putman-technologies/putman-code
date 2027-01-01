import {
  RepositoryContentsError,
  type RepositoryContents,
  type RepositoryContentsFailure,
  type RepositoryTreeEntry,
} from "@t3tools/source-control-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ForgejoCli from "./ForgejoCli.ts";

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const NAME_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/;
const BRANCH = /^(?!.*\.\.)(?!\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;
const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/;
// A server may cap this lower; the page loop follows what it actually returned.
const TREE_PAGE_SIZE = 1_000;
const MAX_PROPOSAL_TREE = 20_000;

const failureOf = (error: ForgejoCli.ForgejoCliError): RepositoryContentsFailure => {
  switch (error.reason) {
    case "not-found":
      return "not-found";
    case "rate-limit":
      return "rate-limited";
    case "authentication":
    case "forbidden":
    case "missing-cli":
    case "wrong-cli":
      return "unauthorized";
    default:
      return error.httpStatus === 409 || error.httpStatus === 422 ? "invalid" : "failed";
  }
};

const fail = (reason: RepositoryContentsFailure, cause?: unknown) =>
  new RepositoryContentsError({ reason, ...(cause === undefined ? {} : { cause }) });

const decodeCommits = decodeJsonResult(Schema.Array(Schema.Struct({ sha: Schema.String })));
const decodeTree = decodeJsonResult(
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
const decodeBlob = decodeJsonResult(
  Schema.Struct({
    content: Schema.String,
    encoding: Schema.Literal("base64"),
    size: Schema.Number,
  }),
);
const decodePull = decodeJsonResult(
  Schema.Struct({ html_url: Schema.String, number: Schema.Number }),
);

/**
 * Reads through `fj` or `gt`, whose sign-ins bind each token to its server: a host nobody signed
 * in to on this server fails `unauthorized` before any request leaves it.
 */
export const make = Effect.gen(function* () {
  const cli = yield* ForgejoCli.ForgejoCli;
  const cwd = yield* HostProcess.HomeDirectory;

  const open = (host: string, repository: string) => {
    const parts = repository.split("/");
    if (!HOST.test(host) || parts.length !== 2 || !parts.every((part) => NAME_SEGMENT.test(part))) {
      return Effect.fail(fail("invalid"));
    }
    const call = (
      path: string,
      request: Pick<ForgejoCli.ForgejoApiInput, "method" | "body"> = {},
    ) =>
      cli
        .api({
          cwd,
          repository: `https://${host}/${repository}`,
          path: `repos/${parts.map(encodeURIComponent).join("/")}/${path}`,
          ...request,
        })
        .pipe(
          Effect.map((response) => response.stdout),
          Effect.mapError((error) => fail(failureOf(error), error)),
        );
    return Effect.succeed(call);
  };

  const resolveCommit: RepositoryContents["resolveCommit"] = Effect.fn(
    "ForgejoRepositoryContents.resolveCommit",
  )(function* (host, repository, ref) {
    const call = yield* open(host, repository);
    if (!BRANCH.test(ref)) return yield* fail("invalid");
    const commits = decodeCommits(
      yield* call(
        `commits?sha=${encodeURIComponent(ref)}&limit=1&stat=false&verification=false&files=false`,
      ),
    );
    const sha = Result.isSuccess(commits) ? commits.success[0]?.sha : undefined;
    return sha !== undefined && OBJECT_ID.test(sha) ? sha : yield* fail("failed");
  });

  const listTree: RepositoryContents["listTree"] = Effect.fn("ForgejoRepositoryContents.listTree")(
    function* (host, repository, commit, maxEntries) {
      const call = yield* open(host, repository);
      if (!OBJECT_ID.test(commit)) return yield* fail("invalid");
      const blobs: Array<RepositoryTreeEntry> = [];
      let listed = 0;
      for (let page = 1; ; page += 1) {
        const tree = decodeTree(
          yield* call(`git/trees/${commit}?recursive=true&per_page=${TREE_PAGE_SIZE}&page=${page}`),
        );
        if (Result.isFailure(tree)) return yield* fail("failed");
        const entries = tree.success.tree;
        for (const entry of entries) {
          if (entry.type === "blob") {
            blobs.push({ path: entry.path, sha: entry.sha, size: entry.size ?? 0 });
          }
        }
        listed += entries.length;
        if (blobs.length > maxEntries) return yield* fail("too-large");
        if (!tree.success.truncated) return blobs;
        // Folders count toward pages but not toward `maxEntries`; neither may run on for ever.
        if (entries.length === 0 || listed > maxEntries * 2) return yield* fail("too-large");
      }
    },
  );

  const readBlob: RepositoryContents["readBlob"] = Effect.fn("ForgejoRepositoryContents.readBlob")(
    function* (host, repository, blobSha, maxBytes) {
      const call = yield* open(host, repository);
      if (!OBJECT_ID.test(blobSha)) return yield* fail("invalid");
      const blob = decodeBlob(yield* call(`git/blobs/${blobSha}`));
      if (Result.isFailure(blob)) return yield* fail("failed");
      if (blob.success.size > maxBytes) return yield* fail("too-large");
      const bytes = Base64.decode(blob.success.content);
      // Forgejo sends empty content for a blob past its own API limit.
      if (Result.isFailure(bytes) || bytes.success.length !== blob.success.size) {
        return yield* fail("failed");
      }
      const text = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes.success),
        catch: () => fail("binary"),
      });
      return text.includes("\0") ? yield* fail("binary") : text;
    },
  );

  const proposeChange: RepositoryContents["proposeChange"] = Effect.fn(
    "ForgejoRepositoryContents.proposeChange",
  )(function* (host, repository, proposal) {
    const call = yield* open(host, repository);
    if (
      !OBJECT_ID.test(proposal.baseCommit) ||
      !BRANCH.test(proposal.branch) ||
      !BRANCH.test(proposal.baseBranch) ||
      proposal.files.length === 0
    ) {
      return yield* fail("invalid");
    }
    const known = new Map(
      (yield* listTree(host, repository, proposal.baseCommit, MAX_PROPOSAL_TREE)).map(
        (entry) => [entry.path, entry.sha] as const,
      ),
    );
    // One request commits every file. Each blob id is the one the change was made against, so
    // Forgejo refuses the commit when the base branch has since changed any of these files.
    yield* call("contents", {
      method: "POST",
      body: {
        branch: proposal.baseBranch,
        new_branch: proposal.branch,
        message: proposal.message,
        files: proposal.files.map((file) => {
          const sha = known.get(file.path);
          return {
            operation: sha === undefined ? "create" : "update",
            path: file.path,
            content: Base64.encode(file.content),
            ...(sha === undefined ? {} : { sha }),
          };
        }),
      },
    });
    const pull = decodePull(
      yield* call("pulls", {
        method: "POST",
        body: {
          title: proposal.title,
          head: proposal.branch,
          base: proposal.baseBranch,
          body: proposal.body,
        },
      }),
    );
    if (Result.isFailure(pull)) return yield* fail("failed");
    return { url: pull.success.html_url, number: pull.success.number };
  });

  return { resolveCommit, listTree, readBlob, proposeChange } satisfies RepositoryContents;
});
