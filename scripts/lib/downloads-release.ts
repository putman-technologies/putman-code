import { isBetaVersion } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const DOWNLOADS_URL = "https://downloads.putmantech.com";
export type DownloadsApp = "stoke" | "putmansmooth";

const Asset = Schema.Struct({
  name: Schema.String,
  size: Schema.Int,
  digest: Schema.String,
  browser_download_url: Schema.String,
});

/** GitHub's release fields that Stoke's apps, its site and Herald read. */
const Release = Schema.Struct({
  tag_name: Schema.String,
  name: Schema.String,
  draft: Schema.Boolean,
  prerelease: Schema.Boolean,
  published_at: Schema.String,
  html_url: Schema.String,
  body: Schema.String,
  assets: Schema.Array(Asset),
});
export type DownloadsRelease = typeof Release.Type;
const DownloadsIndex = Schema.fromJsonString(Schema.Array(Release));
export const decodeDownloadsIndex = Schema.decodeEffect(DownloadsIndex);
const encodeDownloadsIndex = Schema.encodeEffect(DownloadsIndex);

const ManifestFile = Schema.StructWithRest(
  Schema.Struct({ url: Schema.String, sha512: Schema.String }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const Manifest = Schema.StructWithRest(
  Schema.Struct({
    version: Schema.String,
    path: Schema.String,
    sha512: Schema.String,
    files: Schema.NonEmptyArray(ManifestFile),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
type Manifest = typeof Manifest.Type;
const decodeManifest = Schema.decodeEffect(fromYaml(Manifest));
const PublishedManifest = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));
const decodePublishedManifest = Schema.decodeEffect(PublishedManifest);

export interface LocalReleaseFile {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  /** Base64, as update manifests write it. */
  readonly sha512: string;
}

export class DownloadsReleaseError extends Schema.TaggedError<DownloadsReleaseError>()(
  "DownloadsReleaseError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface DownloadsReleaseInput {
  readonly app: DownloadsApp;
  readonly tag: string;
  readonly title: string;
  readonly notes: string;
  readonly publishedAt: string;
  readonly files: ReadonlyArray<LocalReleaseFile>;
  /** Text of the folder's `*.yml` update manifests, by file name. */
  readonly manifests: ReadonlyMap<string, string>;
  /** Text of the folder's SHA256SUMS, when it has one. */
  readonly checksums: string | undefined;
  readonly index: ReadonlyArray<DownloadsRelease>;
  /** Text of the root update manifests already published, by file name. */
  readonly publishedManifests: ReadonlyMap<string, string>;
}

export interface DownloadsReleasePlan {
  readonly checksums: string;
  /** Written after every file, in this order: clients learn of the release only from these. */
  readonly pointers: ReadonlyArray<{ readonly name: string; readonly text: string }>;
}

const fail = (reason: string, cause?: unknown) => new DownloadsReleaseError({ reason, cause });

/** Every platform's manifest names, by the version's track. Full releases also move betas on. */
const requiredStokeManifests = (version: string) =>
  isBetaVersion(version)
    ? ["beta.yml", "beta-mac.yml"]
    : ["latest.yml", "latest-mac.yml", "beta.yml", "beta-mac.yml"];

const checkManifest = Effect.fn("checkManifest")(function* (
  name: string,
  text: string,
  version: string,
  files: ReadonlyMap<string, LocalReleaseFile>,
) {
  const manifest = yield* decodeManifest(text).pipe(
    Effect.mapError((cause) => fail(`${name} is not an update manifest.`, cause)),
  );
  if (manifest.version !== version) {
    return yield* fail(`${name} is for ${manifest.version}, not ${version}.`);
  }
  for (const entry of [...manifest.files, { url: manifest.path, sha512: manifest.sha512 }]) {
    const file = files.get(entry.url);
    if (file === undefined) return yield* fail(`${name} names ${entry.url}, which is missing.`);
    if (file.sha512 !== entry.sha512) {
      return yield* fail(`${entry.url} does not match the SHA-512 in ${name}.`);
    }
    if (!files.has(`${entry.url}.blockmap`)) {
      return yield* fail(`${entry.url}.blockmap is missing.`);
    }
  }
  return manifest;
});

/** The manifest served at the feed's root, whose files are in the release's own folder. */
const rootManifest = (manifest: Manifest, tag: string, notes: string): string =>
  // JSON is YAML, which is what electron-updater parses.
  `${JSON.stringify(
    {
      ...manifest,
      path: `${tag}/${manifest.path}`,
      files: manifest.files.map((file) => ({ ...file, url: `${tag}/${file.url}` })),
      ...(notes === "" ? {} : { releaseNotes: notes }),
    },
    null,
    2,
  )}\n`;

/** Checks a release folder and works out what to write besides its files. */
export const planDownloadsRelease = Effect.fn("planDownloadsRelease")(function* (
  input: DownloadsReleaseInput,
) {
  const version = /^(android-)?v(\d+\.\d+\.\d+(?:-beta\.\d+)?)$/.exec(input.tag)?.[2];
  if (version === undefined) return yield* fail(`'${input.tag}' is not a release tag.`);
  const files = new Map(
    input.files.filter((file) => file.name !== "SHA256SUMS").map((file) => [file.name, file]),
  );
  if (files.size === 0) return yield* fail("The release folder is empty.");
  for (const name of files.keys()) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(name)) return yield* fail(`Rename '${name}'.`);
  }

  const checksums = [...files.values()]
    .toSorted((left, right) => (left.name < right.name ? -1 : 1))
    .map((file) => `${file.sha256}  ${file.name}\n`)
    .join("");
  // Checksums made where the files were built must agree with what is about to be published.
  for (const line of input.checksums?.split(/\r?\n/).filter((entry) => entry !== "") ?? []) {
    const [, sha256, name] = /^([0-9a-f]{64}) [ *](.+)$/.exec(line) ?? [];
    if (name === undefined || files.get(name)?.sha256 !== sha256) {
      return yield* fail(`SHA256SUMS does not match the folder: ${line}`);
    }
  }

  const existing = input.index.find((release) => release.tag_name === input.tag);
  const published = new Map(existing?.assets.map((asset) => [asset.name, asset.digest]));
  for (const [name, digest] of published) {
    const file = files.get(name);
    if (file !== undefined && digest !== `sha256:${file.sha256}`) {
      return yield* fail(`${input.tag} is published with a different ${name}. Use a new version.`);
    }
    if (file === undefined)
      return yield* fail(`${input.tag} is published with ${name}, now missing.`);
  }

  const pointers: Array<{ name: string; text: string }> = [];
  if (input.app === "stoke" && !input.tag.startsWith("android-")) {
    if (!["x64", "arm64"].every((arch) => files.has(`t3-${version}-linux-${arch}.tar.gz`))) {
      return yield* fail("The Linux x64 and arm64 server archives must both be present.");
    }
    for (const name of requiredStokeManifests(version)) {
      const text = input.manifests.get(name);
      if (text === undefined) return yield* fail(`${name} is missing.`);
      const manifest = yield* checkManifest(name, text, version, files);
      const current = input.publishedManifests.get(name);
      if (current !== undefined) {
        const { version: currentVersion } = yield* decodePublishedManifest(current).pipe(
          Effect.mapError((cause) => fail(`The published ${name} is unreadable.`, cause)),
        );
        // Filling in an older release must not move anyone backwards.
        if (compareSemverVersions(currentVersion, version) > 0) continue;
      }
      pointers.push({ name, text: rootManifest(manifest, input.tag, input.notes) });
    }
  }

  const folder = `${DOWNLOADS_URL}/${input.app}/${input.tag}`;
  const release: DownloadsRelease = {
    tag_name: input.tag,
    name: input.title,
    draft: false,
    prerelease: isBetaVersion(version),
    published_at: existing?.published_at ?? input.publishedAt,
    html_url: `${folder}/`,
    body: input.notes,
    assets: [...files.values()].map((file) => ({
      name: file.name,
      size: file.size,
      digest: `sha256:${file.sha256}`,
      browser_download_url: `${folder}/${encodeURIComponent(file.name)}`,
    })),
  };
  const index = [release, ...input.index.filter((entry) => entry.tag_name !== input.tag)].toSorted(
    (left, right) => right.published_at.localeCompare(left.published_at),
  );
  pointers.unshift({
    name: "releases.json",
    text: `${yield* encodeDownloadsIndex(index).pipe(Effect.orDie)}\n`,
  });
  return { checksums, pointers } satisfies DownloadsReleasePlan;
});
