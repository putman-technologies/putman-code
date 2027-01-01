import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// @ts-expect-error -- The Worker is deployed as plain JavaScript.
import worker, { parseRange } from "../infra/downloads/worker.js";
import {
  decodeDownloadsIndex as decodeIndex,
  planDownloadsRelease,
  type DownloadsReleaseInput,
} from "./lib/downloads-release.ts";
import { publishDownloads, readReleaseFolder } from "./publish-downloads.ts";

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Any));

/** Writes a complete Stoke release folder, as the builds and the release Mac leave it. */
const writeRelease = Effect.fn("writeRelease")(function* (directory: string, version: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exe = `Stoke-${version}-x64.exe`;
  const zip = `Stoke-${version}-arm64.zip`;
  const names = [
    exe,
    `${exe}.blockmap`,
    zip,
    `${zip}.blockmap`,
    `Stoke-${version}-macOS-arm64.dmg`,
    `t3-${version}-linux-x64.tar.gz`,
    `t3-${version}-linux-arm64.tar.gz`,
  ];
  for (const name of names) yield* fs.writeFileString(path.join(directory, name), `${name} bytes`);
  const { files } = yield* readReleaseFolder(directory);
  const beta = version.includes("-beta.");
  for (const [suffix, name] of [
    ["", exe],
    ["-mac", zip],
  ] as const) {
    const sha512 = files.find((file) => file.name === name)!.sha512;
    const text = `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: 9\npath: ${name}\nsha512: ${sha512}\nreleaseDate: '2027-01-01T00:00:00.000Z'\n`;
    for (const channel of beta ? ["beta"] : ["latest", "beta"]) {
      yield* fs.writeFileString(path.join(directory, `${channel}${suffix}.yml`), text);
    }
  }
});

const planFor = Effect.fn("planFor")(function* (
  version: string,
  overrides: Partial<DownloadsReleaseInput> = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped();
  yield* writeRelease(directory, version);
  const { files, texts } = yield* readReleaseFolder(directory);
  return yield* planDownloadsRelease({
    app: "stoke",
    tag: `v${version}`,
    title: `Stoke ${version}`,
    notes: "- New things",
    publishedAt: "2027-01-02T00:00:00Z",
    files,
    manifests: texts,
    checksums: undefined,
    index: [],
    publishedManifests: new Map(),
    ...overrides,
  });
});

it.layer(NodeServices.layer)("publish-downloads", (it) => {
  it.effect("announces a full release to stable and beta apps, with files in its own folder", () =>
    Effect.gen(function* () {
      const { pointers } = yield* planFor("2.0.5");
      assert.deepStrictEqual(
        pointers.map((pointer) => pointer.name),
        ["releases.json", "latest.yml", "latest-mac.yml", "beta.yml", "beta-mac.yml"],
      );
      const manifest = yield* decodeJson(pointers[1]!.text);
      assert.equal(manifest.path, "v2.0.5/Stoke-2.0.5-x64.exe");
      assert.equal(manifest.files[0].url, "v2.0.5/Stoke-2.0.5-x64.exe");
      assert.equal(manifest.releaseNotes, "- New things");
      const [release] = yield* decodeIndex(pointers[0]!.text);
      assert.equal(release!.tag_name, "v2.0.5");
      assert.isFalse(release!.prerelease);
      assert.equal(
        release!.assets[0]!.browser_download_url,
        `https://downloads.putmantech.com/stoke/v2.0.5/${release!.assets[0]!.name}`,
      );
    }),
  );

  it.effect("keeps a beta from stable apps, and never moves a feed backwards", () =>
    Effect.gen(function* () {
      const beta = yield* planFor("2.1.0-beta.1");
      assert.deepStrictEqual(
        beta.pointers.map((pointer) => pointer.name),
        ["releases.json", "beta.yml", "beta-mac.yml"],
      );
      const index = yield* decodeIndex(beta.pointers[0]!.text);
      assert.isTrue(index[0]!.prerelease);
      const backfill = yield* planFor("2.0.4", {
        index,
        publishedAt: "2027-01-01T00:00:00Z",
        publishedManifests: new Map(
          beta.pointers.slice(1).map((pointer) => [pointer.name, pointer.text]),
        ),
      });
      assert.deepStrictEqual(
        backfill.pointers.map((pointer) => pointer.name),
        ["releases.json", "latest.yml", "latest-mac.yml"],
      );
      const merged = yield* decodeIndex(backfill.pointers[0]!.text);
      assert.deepStrictEqual(
        merged.map((release) => release.tag_name),
        ["v2.1.0-beta.1", "v2.0.4"],
      );
    }),
  );

  it.effect("refuses incomplete, mismatched and changed releases", () =>
    Effect.gen(function* () {
      const reason = (overrides: Partial<DownloadsReleaseInput>) =>
        planFor("2.0.5", overrides).pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
      assert.include(yield* reason({ manifests: new Map() }), "latest.yml is missing");
      assert.include(yield* reason({ tag: "v2.0.6" }), "must both be present");
      assert.include(
        yield* reason({ checksums: `${"0".repeat(64)}  Stoke-2.0.5-x64.exe\n` }),
        "SHA256SUMS does not match",
      );
      const first = yield* planFor("2.0.5");
      const [release] = yield* decodeIndex(first.pointers[0]!.text);
      const changed = {
        ...release!,
        assets: release!.assets.map((asset) => ({ ...asset, digest: `sha256:${"0".repeat(64)}` })),
      };
      assert.include(yield* reason({ index: [changed] }), "Use a new version");
      // The same files again only refresh the notes.
      const again = yield* planFor("2.0.5", { index: [release!], notes: "- Better words" });
      assert.include(again.pointers[0]!.text, "Better words");
    }),
  );

  it.effect("writes every file before the feeds, and stops when the public copy is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, "release");
      yield* fs.makeDirectory(directory);
      yield* writeRelease(directory, "2.0.5");
      const notesFile = path.join(root, "notes.md");
      yield* fs.writeFileString(notesFile, "Notes");
      const { files } = yield* readReleaseFolder(directory);
      const sizes = new Map(files.map((file) => [file.name, file.size]));
      // The generated checksums hold one line for each published file.
      sizes.set(
        "SHA256SUMS",
        files.reduce((total, file) => total + 64 + 2 + file.name.length + 1, 0),
      );
      const uploads: Array<string> = [];
      // Stands in for the AWS CLI on an empty bucket.
      const spawner = ChildProcessSpawner.make((command) => {
        const args = ChildProcess.isStandardCommand(command) ? command.args.map(String) : [];
        if (args[0] === "s3") uploads.push(args[4]!);
        const exitCode = ChildProcessSpawner.ExitCode(0);
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(exitCode),
            exitStatus: Effect.succeed({ _tag: "Exited", code: exitCode }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout:
              args[0] === "s3api" ? Stream.make(new TextEncoder().encode("null")) : Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });
      const publish = (status: number) =>
        publishDownloads({
          app: "stoke",
          tag: "v2.0.5",
          directory,
          title: "Stoke 2.0.5",
          notesFile,
          publicUrl: "https://downloads.test",
          publishedAt: undefined,
          dryRun: false,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((sent) => {
              const size = sizes.get(new URL(sent.url).pathname.split("/").at(-1)!);
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  sent,
                  // Like Cloudflare, which compresses files and then leaves out their length.
                  new Response(null, {
                    status,
                    headers:
                      sent.headers["accept-encoding"] === "identity"
                        ? { "content-length": String(size) }
                        : {},
                  }),
                ),
              );
            }),
          ),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: {
                  R2_ENDPOINT: "https://r2.test",
                  R2_ACCESS_KEY_ID: "r2-key",
                  R2_SECRET_ACCESS_KEY: "r2-secret",
                },
              }),
            ),
          ),
        );
      const error = yield* Effect.flip(publish(404));
      assert.include(error.message, "was not announced");
      assert.notInclude(uploads, "s3://putman-downloads/stoke/releases.json");
      uploads.length = 0;
      yield* publish(200);
      assert.deepStrictEqual(uploads.slice(-6), [
        "s3://putman-downloads/stoke/v2.0.5/SHA256SUMS",
        "s3://putman-downloads/stoke/releases.json",
        "s3://putman-downloads/stoke/latest.yml",
        "s3://putman-downloads/stoke/latest-mac.yml",
        "s3://putman-downloads/stoke/beta.yml",
        "s3://putman-downloads/stoke/beta-mac.yml",
      ]);
    }),
  );
});

const bytes = new TextEncoder().encode("0123456789");
const objects: Record<string, Uint8Array> = {
  "stoke/v2.0.5/t3.tar.gz": bytes,
  "stoke/latest.yml": bytes,
  "stoke/releases.json": new TextEncoder().encode(
    '[{"tag_name":"v2.0.5","name":"Stoke 2.0.5","published_at":"2027-01-01T00:00:00Z","body":"<b>notes</b>","assets":[]}]',
  ),
};
const env = {
  DOWNLOADS: {
    head: async (key: string) =>
      objects[key] && {
        size: objects[key].length,
        etag: "e1",
        httpEtag: '"e1"',
        uploaded: { toUTCString: () => "Fri, 01 Jan 2027 00:00:00 GMT" },
      },
    get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
      const value = objects[key];
      if (!value) return null;
      const { offset = 0, length = value.length } = options?.range ?? {};
      const response = new Response(value.slice(offset, offset + length));
      return { body: response.body, json: () => response.json() };
    },
  },
};
const request = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  Effect.promise((): Promise<Response> =>
    worker.fetch(new Request(`https://downloads.test${path}`, { method, headers }), env),
  );
const text = (response: Response) => Effect.promise(() => response.text());

it.effect("serves whole files, resumed downloads and the end of a finished one", () =>
  Effect.gen(function* () {
    const file = "/stoke/v2.0.5/t3.tar.gz";
    const whole = yield* request(file);
    assert.equal(yield* text(whole), "0123456789");
    assert.include(whole.headers.get("cache-control"), "immutable");
    assert.include(
      (yield* request("/stoke/latest.yml")).headers.get("cache-control"),
      "max-age=60",
    );
    const resumed = yield* request(file, { range: "bytes=7-" });
    assert.equal(resumed.status, 206);
    assert.equal(resumed.headers.get("content-range"), "bytes 7-9/10");
    assert.equal(yield* text(resumed), "789");
    assert.equal((yield* request(file, { range: "bytes=10-" })).status, 416);
    assert.equal((yield* request(file, { range: "bytes=7-", "if-range": '"old"' })).status, 200);
    assert.equal((yield* request(file, { "if-none-match": '"e1"' })).status, 304);
    const head = yield* request(file, {}, "HEAD");
    assert.equal(head.headers.get("content-length"), "10");
    assert.equal((yield* request(file, {}, "PUT")).status, 405);
    assert.isNull(parseRange("bytes=0-1,4-5", 10));
    assert.deepStrictEqual(parseRange("bytes=-3", 10), { offset: 7, length: 3 });
  }),
);

it.effect("lists only known apps, with release notes escaped", () =>
  Effect.gen(function* () {
    for (const path of ["/stoke/", "/stoke/v2.0.5/"]) {
      const html = yield* text(yield* request(path));
      assert.include(html, "&lt;b&gt;notes");
    }
    for (const path of ["/", "/other/", "/constructor/", "/stoke/v9.9.9/", "/stoke/missing"]) {
      assert.equal((yield* request(path)).status, 404);
    }
    assert.equal((yield* request("/stoke")).status, 301);
  }),
);
