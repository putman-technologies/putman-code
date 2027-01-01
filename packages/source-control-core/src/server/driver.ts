import type {
  SourceControlAppAccess,
  SourceControlProviderKind,
  SourceControlSignInError,
  SourceControlSignInPrompt,
  SourceControlSignInResult,
} from "@t3tools/contracts";
import type * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as FeatureFlags from "@t3tools/shared/FeatureFlags";

import type { SourceControlDefinition } from "../shared/definition.ts";

import type { SourceControlProviderDiscoverySpec } from "./discovery.ts";
import type { IssueTrackerApi } from "./IssueTracker.ts";
import type { PullRequestProviderApi } from "./PullRequestProvider.ts";
import type * as SourceControlHost from "./SourceControlHost.ts";
import type * as SourceControlProvider from "./SourceControlProvider.ts";
import type * as SourceControlRateLimit from "./SourceControlRateLimit.ts";

export interface SourceControlMediaRequest {
  /** A `fetchUrl` this host's definition returned from `mediaUrl`. */
  readonly url: string;
  /** Request headers to forward, such as `range`. */
  readonly headers: Readonly<Record<string, string>>;
  /** `owner/name` of the change request the media is in, else of the checkout it was shown in. */
  readonly repository?: string;
}

/** The server side of a definition's `credentials.appSignIn`. */
export interface SourceControlSignIn {
  /** Replaces any sign-in already pending for `host`; the driver finishes it on its own. */
  readonly start: (
    host: string,
  ) => Effect.Effect<SourceControlSignInPrompt, SourceControlSignInError>;
  /** The outcome of the latest sign-in `start` began for `host`, waiting for it if pending. */
  readonly wait: (
    host: string,
  ) => Effect.Effect<SourceControlSignInResult, SourceControlSignInError>;
  /** Ends the sign-in pending for `host`; its `wait` fails as cancelled. */
  readonly cancel: (host: string) => Effect.Effect<void>;
  /** Whether the sign-in reaches `owner/name`, so clients can suggest installing the app there. */
  readonly access: (
    host: string,
    repository: string,
  ) => Effect.Effect<SourceControlAppAccess["status"]>;
}

/** One file of a repository at a commit. */
export interface RepositoryTreeEntry {
  readonly path: string;
  /** The blob's id, which changes whenever its content does. */
  readonly sha: string;
  readonly size: number;
}

export const RepositoryContentsFailure = Schema.Literals([
  "not-found",
  "unauthorized",
  "rate-limited",
  "too-large",
  "binary",
  "invalid",
  "failed",
]);
export type RepositoryContentsFailure = typeof RepositoryContentsFailure.Type;

/** Carries no host text, path or token, so callers can show its reason as is. */
export class RepositoryContentsError extends Schema.TaggedError<RepositoryContentsError>()(
  "RepositoryContentsError",
  { reason: RepositoryContentsFailure, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `The repository could not be read: ${this.reason}.`;
  }
}

export interface RepositoryChangeProposal {
  /** The branch the pull request merges into. */
  readonly baseBranch: string;
  /**
   * The commit the change was made against. The new branch starts there, or at the base branch's
   * head when the host can check that none of `files` changed since.
   */
  readonly baseCommit: string;
  readonly branch: string;
  readonly message: string;
  readonly title: string;
  readonly body: string;
  readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
}

/**
 * Reads a repository at a pinned commit and proposes changes to it as pull requests, with the
 * credential the host already uses. Nothing here widens what that credential can do.
 */
export interface RepositoryContents {
  /** The commit a branch, tag or SHA points at now. */
  readonly resolveCommit: (
    host: string,
    repository: string,
    ref: string,
  ) => Effect.Effect<string, RepositoryContentsError>;
  /** Every file at `commit`. Fails `too-large` past `maxEntries` or when the host cut the list. */
  readonly listTree: (
    host: string,
    repository: string,
    commit: string,
    maxEntries: number,
  ) => Effect.Effect<ReadonlyArray<RepositoryTreeEntry>, RepositoryContentsError>;
  /** A blob's UTF-8 text; fails `too-large` past `maxBytes` and `binary` for anything else. */
  readonly readBlob: (
    host: string,
    repository: string,
    blobSha: string,
    maxBytes: number,
  ) => Effect.Effect<string, RepositoryContentsError>;
  /** Commits `files` on a new branch and opens a pull request for review. */
  readonly proposeChange: (
    host: string,
    repository: string,
    proposal: RepositoryChangeProposal,
  ) => Effect.Effect<{ readonly url: string; readonly number: number }, RepositoryContentsError>;
}

export interface SourceControlDriverInstance {
  readonly sourceControl: SourceControlProvider.SourceControlProvider["Service"];
  readonly discovery: SourceControlProviderDiscoverySpec;
  /** Null for a host whose pull requests this build cannot read. */
  readonly pullRequests: PullRequestProviderApi | null;
  /** Absent for a host whose issues this build cannot read. */
  readonly issues?: IssueTrackerApi;
  /**
   * Fetches media the definition's `mediaUrl` claimed, with the credential the host serves it
   * to. Null when the fetch went nowhere a response could come from, such as a redirect loop.
   */
  readonly fetchMedia?: (
    request: SourceControlMediaRequest,
  ) => Effect.Effect<
    HttpClientResponse.HttpClientResponse | null,
    HttpClientError.HttpClientError,
    Scope.Scope
  >;
  readonly signIn?: SourceControlSignIn;
  /** Whether the server's account on `host` starred `repository` (`owner/name`). */
  readonly isRepositoryStarred?: (host: string, repository: string) => Effect.Effect<boolean>;
  /** Stars `repository` as the server's account on `host`; false when the forge refused. */
  readonly starRepository?: (host: string, repository: string) => Effect.Effect<boolean>;
  /** Absent for a host this build cannot read files from. */
  readonly repositoryContents?: RepositoryContents;
}

/** What the server gives every driver. A driver builds anything else it needs itself. */
export type SourceControlDriverServices =
  | SourceControlHost.SourceControlHost
  | SourceControlRateLimit.SourceControlRateLimit
  | HttpClient.HttpClient
  | FileSystem.FileSystem
  | Digest.Digest
  | FeatureFlags.FeatureFlags;

export interface SourceControlDriver {
  readonly kind: SourceControlProviderKind;
  readonly definition: SourceControlDefinition;
  /**
   * Run once per server, in a scope that lasts as long as the server. State a host shares across
   * everything that talks to it, such as GitHub's quota reserve and rate-limit pause, lives in
   * what this builds, so building it twice would split that state.
   */
  readonly make: Effect.Effect<
    SourceControlDriverInstance,
    never,
    SourceControlDriverServices | Scope.Scope
  >;
}

export const defineSourceControlDriver = (driver: SourceControlDriver): SourceControlDriver =>
  driver;

/**
 * `make` over a host's own `services`, built into the caller's scope so they live as long as the
 * instance that holds them.
 */
export const withOwnServices = <A, R, ROut, RIn>(
  make: Effect.Effect<A, never, R>,
  services: Layer.Layer<ROut, never, RIn>,
): Effect.Effect<A, never, Exclude<R, ROut> | RIn | Scope.Scope> =>
  Layer.build(services).pipe(Effect.flatMap((context) => make.pipe(Effect.provide(context))));
