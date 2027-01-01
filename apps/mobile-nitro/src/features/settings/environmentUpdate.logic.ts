import {
  cliReleaseChannelOf,
  isBetaVersion,
  newestCliReleaseVersion,
} from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";

export const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optionalKey(Schema.Boolean),
});
type Release = typeof Release.Type;

/** The newest release on `currentVersion`'s channel when newer; null when current; undefined when none is listed. */
export function newerRelease(
  currentVersion: string,
  releases: ReadonlyArray<Release>,
): string | null | undefined {
  const version = newestCliReleaseVersion(releases, cliReleaseChannelOf(currentVersion), {
    skipBetas: !isBetaVersion(currentVersion),
  });
  if (version === undefined) return undefined;
  return compareSemverVersions(version, currentVersion) > 0 ? version : null;
}
