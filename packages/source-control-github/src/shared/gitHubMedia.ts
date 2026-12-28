import type { SourceControlMediaUrl } from "@t3tools/source-control-core/shared/definition";

/**
 * Only hosts where a credential is what decides the answer belong here. `objects.githubusercontent.com`
 * and the `private-user-images` links GitHub's own HTML carries are already signed and load on their
 * own, and a token does nothing for them once that signature expires.
 */
const WEB_HOSTS = new Set(["github.com", "www.github.com"]);
const RAW_HOST = "raw.githubusercontent.com";
const LFS_HOST = "media.githubusercontent.com";
export const GITHUB_CREDENTIALED_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  ...WEB_HOSTS,
  RAW_HOST,
  LFS_HOST,
]);

const ATTACHMENT_PATH_PATTERN = /^\/user-attachments\/assets\/[\w-]+$/u;
const LEGACY_ATTACHMENT_PATH_PATTERN = /^\/[^/]+\/[^/]+\/assets\/\d+\/[\w-]+$/u;
/** `blob` and `raw` both address file bytes; `raw` is the one the token is honoured on. */
const REPOSITORY_FILE_PATTERN = /^\/([^/]+)\/([^/]+)\/(?:raw|blob)\/(.*[^/])$/u;
/** GitHub rejects 40-hex branch and tag names, and serves no SHA-256 repositories. */
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const REPOSITORY_SEGMENT_PATTERN = /^(?!\.{1,2}$)[\w.-]+$/u;

function fileName(fetchUrl: string): string {
  const segment = new URL(fetchUrl).pathname.split("/").pop() ?? "";
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  const name = decoded.replace(/[\p{Cc}\\/]/gu, "");
  return name.length > 0 ? name : "github-media";
}

/** The repository a URL reads from, when the path segments from `at` spell `owner/name`. */
function repositoryAt(fetchUrl: string, at: number): Pick<SourceControlMediaUrl, "repository"> {
  const [owner, name] = new URL(fetchUrl).pathname.split("/").slice(at, at + 2);
  return owner !== undefined &&
    name !== undefined &&
    REPOSITORY_SEGMENT_PATTERN.test(owner) &&
    REPOSITORY_SEGMENT_PATTERN.test(name)
    ? { repository: `${owner}/${name}` }
    : {};
}

function media(
  fetchUrl: string,
  extra: Pick<SourceControlMediaUrl, "kind" | "immutable" | "repository"> = {},
): SourceControlMediaUrl {
  return { fetchUrl, fileName: fileName(fetchUrl), ...extra };
}

/** A branch or tag can move; a raw file is fixed only when read at a full commit SHA. */
function rawFile(fetchUrl: string): SourceControlMediaUrl {
  const ref = new URL(fetchUrl).pathname.split("/")[3] ?? "";
  return media(fetchUrl, {
    ...repositoryAt(fetchUrl, 1),
    ...(COMMIT_SHA_PATTERN.test(ref) ? { immutable: true } : {}),
  });
}

/** Where GitHub serves a Git LFS object; a raw read of an LFS-tracked file returns its pointer. */
export function gitHubLfsMediaUrl(rawUrl: string): string | null {
  const url = URL.parse(rawUrl);
  return url?.protocol === "https:" && url.hostname.toLowerCase() === RAW_HOST
    ? `https://${LFS_HOST}/media${url.pathname}${url.search}`
    : null;
}

export function gitHubMediaUrl(url: URL): SourceControlMediaUrl | null {
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host === RAW_HOST) return rawFile(`https://${host}${url.pathname}${url.search}`);
  if (host === LFS_HOST) {
    const fetchUrl = `https://${host}${url.pathname}${url.search}`;
    return media(fetchUrl, url.pathname.startsWith("/media/") ? repositoryAt(fetchUrl, 2) : {});
  }
  if (!WEB_HOSTS.has(host)) return null;
  if (ATTACHMENT_PATH_PATTERN.test(url.pathname)) {
    return media(`https://github.com${url.pathname}`, { kind: "unknown", immutable: true });
  }
  // A legacy upload's path names a repository, but nothing says GitHub finds the file by more than
  // its id, so neither kind of upload names one.
  if (LEGACY_ATTACHMENT_PATH_PATTERN.test(url.pathname)) {
    return media(`https://github.com${url.pathname}`, { immutable: true });
  }
  const repositoryFile = REPOSITORY_FILE_PATTERN.exec(url.pathname);
  return repositoryFile
    ? rawFile(`https://${RAW_HOST}/${repositoryFile[1]}/${repositoryFile[2]}/${repositoryFile[3]}`)
    : null;
}

export function gitHubRawFileUrl(input: {
  readonly repositoryUrl: string;
  readonly sha: string;
  readonly path: string;
}): string | null {
  if (!COMMIT_SHA_PATTERN.test(input.sha)) return null;
  const path = input.path.split("/").map(encodeURIComponent).join("/");
  let url: URL;
  try {
    url = new URL(`${input.repositoryUrl}/raw/${input.sha}/${path}`);
  } catch {
    return null;
  }
  return gitHubMediaUrl(url) === null ? null : url.toString();
}
