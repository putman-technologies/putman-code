import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const GITDIR_LINE = /^gitdir:\s*(.+?)\s*$/m;

/**
 * Whether a folder a member names for a thread is their project's: its checkout, a folder inside
 * it, or one of the worktrees its repository registers. Links are followed, so neither can point
 * elsewhere.
 */
export const isProjectFolder = Effect.fn("people.isProjectFolder")(function* (
  workspaceRoot: string,
  folder: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = (target: string) =>
    fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => null));
  const read = (file: string) =>
    fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => null));
  const requested = yield* real(folder);
  const root = yield* real(workspaceRoot);
  if (requested === null || root === null) return false;
  const relative = path.relative(root, requested);
  if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    return true;
  }
  // Git keeps each linked worktree's `.git` path in `<common dir>/worktrees/<name>/gitdir`.
  const dotGit = path.join(root, ".git");
  const linked = (yield* read(dotGit))?.match(GITDIR_LINE)?.[1];
  const gitDir = linked === undefined ? dotGit : path.resolve(root, linked);
  const commonDir = path.resolve(
    gitDir,
    (yield* read(path.join(gitDir, "commondir")))?.trim() || ".",
  );
  const registered = path.join(commonDir, "worktrees");
  const names = yield* fileSystem
    .readDirectory(registered)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const candidates = path.basename(commonDir) === ".git" ? [path.dirname(commonDir)] : [];
  for (const name of names) {
    const worktreeGit = (yield* read(path.join(registered, name, "gitdir")))?.trim();
    if (worktreeGit) candidates.push(path.dirname(path.resolve(registered, name, worktreeGit)));
  }
  for (const candidate of candidates) {
    if ((yield* real(candidate)) === requested) return true;
  }
  return false;
});

/** Whether `folder` is a folder of any of these projects, for a call that names no project. */
export const isFolderOfAny = Effect.fn("people.isFolderOfAny")(function* (
  workspaceRoots: ReadonlyArray<string>,
  folder: string,
) {
  for (const root of workspaceRoots) {
    if (yield* isProjectFolder(root, folder)) return true;
  }
  return false;
});
