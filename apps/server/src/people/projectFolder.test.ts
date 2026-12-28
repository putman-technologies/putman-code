import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { isFolderOfAny, isProjectFolder } from "./projectFolder.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-folder-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("takes a project's checkout, folders in it and its worktrees, and nothing else", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const base = yield* fs.makeTempDirectoryScoped({ prefix: "t3-project-folder-" });
    const root = path.join(base, "shared");
    const worktree = path.join(base, "worktrees", "feature");
    const elsewhere = path.join(base, "owner-private");
    yield* fs.makeDirectory(path.join(root, "packages", "web"), { recursive: true });
    yield* fs.makeDirectory(elsewhere, { recursive: true });
    const command = (args: Array<string>) =>
      git.execute({ operation: "project-folder-test", cwd: root, args });
    yield* command(["init", "-b", "main"]);
    yield* command(["config", "user.email", "folder@example.test"]);
    yield* command(["config", "user.name", "Folder test"]);
    yield* command(["commit", "--allow-empty", "-m", "initial"]);
    yield* command(["worktree", "add", "-b", "feature", worktree]);
    yield* fs.symlink(elsewhere, path.join(root, "escape"));
    const check = (folder: string) => isProjectFolder(root, folder);

    expect(yield* check(root)).toBe(true);
    expect(yield* check(path.join(root, "packages", "web"))).toBe(true);
    expect(yield* check(worktree)).toBe(true);
    expect(yield* check(elsewhere)).toBe(false);
    expect(yield* check(path.join(root, "escape"))).toBe(false);
    expect(yield* check(path.join(root, "..", "owner-private"))).toBe(false);
    expect(yield* check(path.join(root, "missing"))).toBe(false);

    // A call that names only a folder takes one of any shared project, and none without one.
    expect(yield* isFolderOfAny([elsewhere, root], worktree)).toBe(true);
    expect(yield* isFolderOfAny([root], elsewhere)).toBe(false);
    expect(yield* isFolderOfAny([], root)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
