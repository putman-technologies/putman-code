// Preview builds share nightly branding but ship without an update feed.
const PRERELEASE_VERSION_PATTERN = /^[^-+]+-(?:nightly|preview)\.\d{8}\.\d+$/;

export function isNightlyDesktopVersion(version: string): boolean {
  return PRERELEASE_VERSION_PATTERN.test(version);
}

const SIDE_BY_SIDE_PREVIEW_PATTERN = /^[^-+]+(?:-[^+]*)?-preview\.\d{8}\.\d+$/;

/**
 * PutmanCode preview builds (`<version>-preview.YYYYMMDD.N`) install beside the released app:
 * their own name, app id, data folder and link scheme, and no update feed.
 */
export function isSideBySidePreviewVersion(version: string): boolean {
  return SIDE_BY_SIDE_PREVIEW_PATTERN.test(version);
}
