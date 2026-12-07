import type { DesktopUpdateManualInstallReason } from "@t3tools/contracts";

// Squirrel.Mac refuses a build whose signing identity differs from the running app's (beta and
// stable are signed differently); NSIS reports ERR_UPDATER_INVALID_SIGNATURE for the same case.
const SIGNATURE_FAILURE =
  /code signature|did not pass validation|code requirement|ERR_UPDATER_INVALID_SIGNATURE|not signed by the application owner/i;

const MISSING_RELEASE_FILE =
  /\[(?:ERR_UPDATER_(?:CHANNEL_FILE|ZIP_FILE|ASSET|RELEASE|LATEST_VERSION)_NOT_FOUND|ERR_UPDATER_NO_PUBLISHED_VERSIONS|ERR_UPDATER_NO_FILES_PROVIDED|HTTP_ERROR_404)\]/;

/** A failure retrying cannot fix, from `describeUpdateErrorCause`'s summary of the updater error. */
export function classifyDesktopUpdateFailure(
  description: string,
): Exclude<DesktopUpdateManualInstallReason, "repeated-failure"> | null {
  if (SIGNATURE_FAILURE.test(description)) return "signature";
  if (MISSING_RELEASE_FILE.test(description)) return "missing-release-file";
  return null;
}

/** Installs of one version that failed or did not apply; the second one stops offering a retry. */
export interface DesktopUpdateInstallFailures {
  readonly version: string;
  readonly count: number;
}

export function recordDesktopUpdateInstallFailure(
  previous: DesktopUpdateInstallFailures | null,
  version: string,
): DesktopUpdateInstallFailures {
  return { version, count: previous?.version === version ? previous.count + 1 : 1 };
}

export function resolveDesktopUpdateInstallFailureReason(
  description: string,
  failures: DesktopUpdateInstallFailures,
): DesktopUpdateManualInstallReason | null {
  return (
    classifyDesktopUpdateFailure(description) ?? (failures.count >= 2 ? "repeated-failure" : null)
  );
}
