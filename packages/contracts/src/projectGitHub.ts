import * as Schema from "effect/Schema";
import { IsoDateTime, ProjectId } from "./baseSchemas.ts";
import { PullRequestListEntry } from "./pullRequest.ts";

/** Links read from a forge are rendered as hrefs, so only credential-free HTTPS survives. */
export function httpsWebUrl(value: string | null | undefined): string | null {
  if (!value || value.length > 4096) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export const ProductionDeployment = Schema.Struct({
  repository: Schema.String,
  host: Schema.String,
  revision: Schema.String,
  environment: Schema.String,
  state: Schema.String,
  at: IsoDateTime,
  url: Schema.NullOr(Schema.String.check(Schema.makeFilter((s) => httpsWebUrl(s) !== null))),
});
export type ProductionDeployment = typeof ProductionDeployment.Type;

/** Default-branch commits after a revision, with the merged pull requests each one carries. */
export const UnshippedCommits = Schema.Array(
  Schema.Struct({ sha: Schema.String, title: Schema.String, pulls: Schema.Array(Schema.Int) }),
);
export type UnshippedCommits = typeof UnshippedCommits.Type;

export const ProjectGitHubStatusInput = Schema.Struct({ projectId: ProjectId });
export type ProjectGitHubStatusInput = typeof ProjectGitHubStatusInput.Type;

export const ProjectGitHubStatus = Schema.Struct({
  title: Schema.String,
  /** Null when the project's pull requests cannot be listed. */
  open: Schema.NullOr(Schema.Array(PullRequestListEntry)),
  truncated: Schema.Boolean,
  /** Newest first. Null when the host cannot report deployments. */
  production: Schema.NullOr(Schema.Array(ProductionDeployment)),
  /** Null without a successful production deployment or a verifiable comparison. */
  unshipped: Schema.NullOr(UnshippedCommits),
});
export type ProjectGitHubStatus = typeof ProjectGitHubStatus.Type;

export class ProjectGitHubStatusError extends Schema.TaggedError<ProjectGitHubStatusError>()(
  "ProjectGitHubStatusError",
  { message: Schema.String },
) {}
