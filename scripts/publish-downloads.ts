#!/usr/bin/env node
// Publishes one release folder to https://downloads.putmantech.com. See infra/downloads/README.md.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import { Argument, Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  DOWNLOADS_URL,
  decodeDownloadsIndex,
  DownloadsReleaseError,
  planDownloadsRelease,
  type DownloadsApp,
  type LocalReleaseFile,
} from "./lib/downloads-release.ts";

const BUCKET = "putman-downloads";
const decodeRootKeys = Schema.decodeEffect(
  Schema.fromJsonString(Schema.NullOr(Schema.Array(Schema.String))),
);
const ROOT_MANIFESTS = ["latest.yml", "latest-mac.yml", "beta.yml", "beta-mac.yml"];

/** Runs the AWS CLI against the bucket's S3 endpoint with R2's own keys, never this machine's. */
const makeS3 = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* Config.all({
    endpoint: Config.String("R2_ENDPOINT"),
    accessKeyId: Config.Redacted("R2_ACCESS_KEY_ID"),
    secretAccessKey: Config.Redacted("R2_SECRET_ACCESS_KEY"),
  });
  return Effect.fn("runAws")(function* (args: ReadonlyArray<string>) {
    const child = yield* spawner.spawn(
      ChildProcess.make("aws", [...args, "--endpoint-url", env.endpoint], {
        env: {
          AWS_ACCESS_KEY_ID: Redacted.value(env.accessKeyId),
          AWS_SECRET_ACCESS_KEY: Redacted.value(env.secretAccessKey),
          AWS_SESSION_TOKEN: "",
          AWS_CONFIG_FILE: "/dev/null",
          AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
          AWS_REGION: "auto",
          AWS_REQUEST_CHECKSUM_CALCULATION: "when_required",
          AWS_RESPONSE_CHECKSUM_VALIDATION: "when_required",
        },
        extendEnv: true,
        stderr: "inherit",
      }),
    );
    const output = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString);
    const exitCode = Number(yield* child.exitCode);
    if (exitCode !== 0) {
      return yield* new DownloadsReleaseError({
        reason: `aws ${args[0]} ${args[1]} exited with code ${exitCode}.`,
      });
    }
    return output;
  }, Effect.scoped);
});

export const readReleaseFolder = Effect.fn("readReleaseFolder")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: Array<LocalReleaseFile> = [];
  const texts = new Map<string, string>();
  for (const name of (yield* fs.readDirectory(directory)).toSorted()) {
    const bytes = yield* fs.readFile(path.join(directory, name));
    const digest = (algorithm: string) =>
      Effect.promise(() => crypto.subtle.digest(algorithm, new Uint8Array(bytes))).pipe(
        Effect.map((buffer) => new Uint8Array(buffer)),
      );
    files.push({
      name,
      size: bytes.byteLength,
      sha256: Hex.encode(yield* digest("SHA-256")),
      sha512: Base64.encode(yield* digest("SHA-512")),
    });
    if (name.endsWith(".yml") || name === "SHA256SUMS") {
      texts.set(name, new TextDecoder().decode(bytes));
    }
  }
  return { files, texts };
});

export const publishDownloads = Effect.fn("publishDownloads")(function* (input: {
  readonly app: DownloadsApp;
  readonly tag: string;
  readonly directory: string;
  readonly title: string;
  readonly notesFile: string;
  readonly publicUrl: string;
  readonly publishedAt: string | undefined;
  readonly dryRun: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const s3 = yield* makeS3;
  const work = yield* fs.makeTempDirectoryScoped({ prefix: "publish-downloads-" });
  const prefix = `s3://${BUCKET}/${input.app}`;

  // Read the bucket, not the public address, whose copies can be a minute old.
  const keys = yield* s3([
    "s3api",
    "list-objects-v2",
    `--bucket=${BUCKET}`,
    `--prefix=${input.app}/`,
    "--delimiter=/",
    "--query=Contents[].Key",
    "--output=json",
  ]).pipe(Effect.flatMap(decodeRootKeys));
  const readRoot = Effect.fn("readRoot")(function* (name: string) {
    if (!keys?.includes(`${input.app}/${name}`)) return undefined;
    return yield* s3(["s3", "cp", "--only-show-errors", `${prefix}/${name}`, "-"]);
  });
  const indexText = yield* readRoot("releases.json");
  const publishedManifests = new Map<string, string>();
  for (const name of ROOT_MANIFESTS) {
    const text = yield* readRoot(name);
    if (text !== undefined) publishedManifests.set(name, text);
  }

  const { files, texts } = yield* readReleaseFolder(input.directory);
  const plan = yield* planDownloadsRelease({
    app: input.app,
    tag: input.tag,
    title: input.title,
    notes: (yield* fs.readFileString(input.notesFile)).trim(),
    publishedAt: input.publishedAt ?? DateTime.formatIso(yield* DateTime.now),
    files,
    manifests: texts,
    checksums: texts.get("SHA256SUMS"),
    index: indexText === undefined ? [] : yield* decodeDownloadsIndex(indexText),
    publishedManifests,
  });

  const summary = `${files.length} files to ${input.app}/${input.tag}/, then ${plan.pointers.map((pointer) => pointer.name).join(", ")}`;
  if (input.dryRun) {
    yield* Console.log(`Dry run, nothing written: ${summary}`);
    return;
  }

  const checksumsPath = path.join(work, "SHA256SUMS");
  yield* fs.writeFileString(checksumsPath, plan.checksums);
  const uploads = files
    .filter((file) => file.name !== "SHA256SUMS")
    .map((file) => ({
      name: file.name,
      size: file.size,
      from: path.join(input.directory, file.name),
    }));
  uploads.push({
    name: "SHA256SUMS",
    size: new TextEncoder().encode(plan.checksums).byteLength,
    from: checksumsPath,
  });
  for (const upload of uploads) {
    yield* s3([
      "s3",
      "cp",
      "--only-show-errors",
      upload.from,
      `${prefix}/${input.tag}/${upload.name}`,
    ]);
  }
  // Nobody is told about the release until the public address serves every file of it.
  for (const upload of uploads) {
    const url = `${input.publicUrl}/${input.app}/${input.tag}/${upload.name}`;
    // Cloudflare compresses text files and then leaves out their length.
    const response = yield* http.head(url, { headers: { "accept-encoding": "identity" } });
    if (response.status !== 200 || Number(response.headers["content-length"]) !== upload.size) {
      return yield* new DownloadsReleaseError({
        reason: `${url} answered ${response.status}, so the release was not announced.`,
      });
    }
  }
  for (const pointer of plan.pointers) {
    const from = path.join(work, pointer.name);
    yield* fs.writeFileString(from, pointer.text);
    yield* s3(["s3", "cp", "--only-show-errors", from, `${prefix}/${pointer.name}`]);
  }
  yield* Console.log(`Published ${summary}`);
}, Effect.scoped);

export const publishDownloadsCommand = Command.make(
  "publish-downloads",
  {
    app: Argument.Literals("app", ["stoke", "putmansmooth"]),
    tag: Argument.String("tag").pipe(Argument.withDescription("v2.0.5, or android-v2.0.5.")),
    directory: Argument.String("directory").pipe(
      Argument.withDescription("Folder holding exactly the release's files."),
    ),
    title: Flag.String("title"),
    notesFile: Flag.String("notes-file"),
    publicUrl: Flag.String("public-url").pipe(Flag.withDefault(DOWNLOADS_URL)),
    publishedAt: Flag.String("published-at").pipe(
      Flag.withDescription("ISO time, for a release first published elsewhere."),
      Flag.optional,
    ),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
  },
  (input) => publishDownloads({ ...input, publishedAt: Option.getOrUndefined(input.publishedAt) }),
).pipe(Command.withDescription("Publish a release folder to the public downloads home."));

if (import.meta.main) {
  Command.run(publishDownloadsCommand, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.merge(FetchHttpClient.layer, NodeServices.layer)),
    NodeRuntime.runMain,
  );
}
