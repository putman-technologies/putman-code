import type { ThreadId } from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isFilesystemRoot } from "../worktreesDirectory.ts";

export class NotesVaultOffError extends Schema.TaggedError<NotesVaultOffError>()(
  "NotesVaultOffError",
  {},
) {
  override get message(): string {
    return "No notes vault is set on this machine. The user can choose its folder in Settings.";
  }
}

export class NotesVaultFolderError extends Schema.TaggedError<NotesVaultFolderError>()(
  "NotesVaultFolderError",
  { cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return "The notes vault set in Settings is not a folder on this machine. The user can fix it in Settings.";
  }
}

export class NotesVaultPathError extends Schema.TaggedError<NotesVaultPathError>()(
  "NotesVaultPathError",
  { path: Schema.String },
) {
  override get message(): string {
    return `"${this.path}" is not a note path. Use a vault-relative path with forward slashes, ending in .md or no extension, with no "..", empty or dot-led parts, no \\ : * ? " < > | characters, and no symlinks.`;
  }
}

export class NotesVaultNoteExistsError extends Schema.TaggedError<NotesVaultNoteExistsError>()(
  "NotesVaultNoteExistsError",
  { path: Schema.String },
) {
  override get message(): string {
    return `A note already exists at ${this.path}. Read it, then replace or append.`;
  }
}

export class NotesVaultNoteNotFoundError extends Schema.TaggedError<NotesVaultNoteNotFoundError>()(
  "NotesVaultNoteNotFoundError",
  { path: Schema.String },
) {
  override get message(): string {
    return `There is no note at ${this.path}.`;
  }
}

export class NotesVaultIoError extends Schema.TaggedError<NotesVaultIoError>()(
  "NotesVaultIoError",
  {
    operation: Schema.Literals(["read", "write"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not ${this.operation} the note at ${this.path}.`;
  }
}

export type NotesVaultError =
  | NotesVaultOffError
  | NotesVaultFolderError
  | NotesVaultPathError
  | NotesVaultNoteExistsError
  | NotesVaultNoteNotFoundError
  | NotesVaultIoError;

export type NotesVaultWriteMode = "create" | "replace" | "append";

type RootError = NotesVaultOffError | NotesVaultFolderError;

export class NotesVault extends Context.Service<
  NotesVault,
  {
    /** A vault path is set and looks usable here; the folder itself is checked on use. */
    readonly enabled: Effect.Effect<boolean>;
    readonly search: (input: {
      readonly query: string;
      readonly limit?: number | undefined;
    }) => Effect.Effect<
      {
        readonly notes: ReadonlyArray<{
          readonly path: string;
          readonly modifiedAt?: string;
          readonly lines: ReadonlyArray<string>;
        }>;
      },
      RootError
    >;
    readonly read: (input: { readonly path: string }) => Effect.Effect<
      {
        readonly path: string;
        readonly content: string;
        readonly truncated: boolean;
        readonly modifiedAt?: string;
      },
      RootError | NotesVaultPathError | NotesVaultNoteNotFoundError | NotesVaultIoError
    >;
    readonly write: (input: {
      readonly path: string;
      readonly content: string;
      readonly mode: NotesVaultWriteMode;
    }) => Effect.Effect<
      { readonly path: string },
      RootError | NotesVaultPathError | NotesVaultNoteExistsError | NotesVaultIoError
    >;
    /** One line in this machine's daily note, in server local time. */
    readonly log: (input: {
      readonly entry: string;
      readonly context?: { readonly project?: string; readonly thread?: string };
    }) => Effect.Effect<
      { readonly path: string },
      RootError | NotesVaultPathError | NotesVaultIoError
    >;
    readonly saveChatSummary: (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly project: string;
      readonly settledAt: DateTime.Utc;
      readonly summary: string;
    }) => Effect.Effect<
      { readonly path: string },
      RootError | NotesVaultPathError | NotesVaultIoError
    >;
  }
>()("t3/notesVault/NotesVault") {}

const SEARCH_DEFAULT_LIMIT = 20;
const SEARCH_MAX_LIMIT = 50;
const SEARCH_MAX_FILES = 5_000;
const SEARCH_MAX_FILE_BYTES = 1_000_000;
const SEARCH_LINES = 3;
const SEARCH_LINE_CHARS = 200;
const READ_MAX_BYTES = 256_000;
const TITLE_MAX_CHARS = 80;

// Windows refuses these in names, and the vault syncs to every device the user has.
const UNSAFE_NAME = /[\\/:*?"<>|\p{Cc}]/u;
// Obsidian on Mac and Linux allows these in names, so existing notes may have them.
const UNSAFE_EXISTING_NAME = /[\\/:\p{Cc}]/u;
const UNSAFE_NAME_ALL = /[\\/:*?"<>|\p{Cc}]/gu;

/** The note's path parts with ".md" added, or null. "v1.2" has no extension; "notes.txt" does. */
const noteSegments = (notePath: string): ReadonlyArray<string> | null => {
  const segments = notePath.split("/");
  const last = segments.at(-1) ?? "";
  const suffix = /\.([^.\s]{1,10})$/.exec(last)?.[1];
  const extension = suffix !== undefined && /\p{L}/u.test(suffix) ? suffix : undefined;
  if (extension !== undefined && extension.toLowerCase() !== "md") return null;
  const named = extension === undefined ? [...segments.slice(0, -1), `${last}.md`] : segments;
  return named.every(
    (segment) =>
      segment.trim() === segment &&
      segment.length > 0 &&
      !segment.startsWith(".") &&
      !UNSAFE_EXISTING_NAME.test(segment),
  )
    ? named
    : null;
};

const oneLine = (value: string) => value.replaceAll(/\s+/g, " ").trim();

/** A file or folder name from a label: no separators, edge dots or blanks, at most `max` characters. */
const safeName = (value: string, max: number, fallback: string) => {
  const clean = (text: string) =>
    oneLine(text.replaceAll(UNSAFE_NAME_ALL, "-")).replace(/^[.\s]+|[.\s]+$/g, "");
  const name = clean(Array.from(clean(value)).slice(0, max).join(""));
  return name === "" ? fallback : name;
};

/** A double-quoted YAML scalar on one line. */
const yamlString = (value: string) =>
  `"${oneLine(value)
    .replaceAll(/\p{Cc}/gu, "")
    .replaceAll(/["\\]/g, "\\$&")}"`;

const pad = (value: number) => String(value).padStart(2, "0");

const localParts = (at: DateTime.DateTime) =>
  DateTime.toParts(DateTime.setZone(at, DateTime.zoneMakeLocal()));

const localDay = (at: DateTime.DateTime) => {
  const parts = localParts(at);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
};

const appendLine = (existing: string, line: string) =>
  existing === "" || existing.endsWith("\n") ? `${existing}${line}` : `${existing}\n${line}`;

const occurrences = (text: string, word: string) => {
  let count = 0;
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + word.length)) count++;
  return count;
};

const matchingLines = (content: string, words: ReadonlyArray<string>) => {
  const lines: Array<string> = [];
  if (words.length === 0) return lines;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    const lower = line.toLowerCase();
    const hits = words.map((word) => lower.indexOf(word)).filter((index) => index !== -1);
    if (hits.length === 0) continue;
    // Start a little before the first hit, so a long line shows why it matched.
    const start = Math.max(0, Math.min(Math.min(...hits) - 60, line.length - SEARCH_LINE_CHARS));
    const end = start + SEARCH_LINE_CHARS;
    lines.push(`${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`);
    if (lines.length === SEARCH_LINES) break;
  }
  return lines;
};

const modifiedAt = (info: FileSystem.File.Info) =>
  Option.match(info.mtime, {
    onNone: () => ({}),
    onSome: (mtime) => ({ modifiedAt: mtime.toISOString() }),
  });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const home = yield* HostProcess.HomeDirectory;
  // One writer at a time, so an append or a daily log line never loses a concurrent one.
  const writes = yield* Semaphore.make(1);

  // Unreadable settings keep the vault off.
  const setting = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.notesVaultPath),
    Effect.orElseSucceed(() => ""),
  );

  /** Null for a filesystem root or a path that is not absolute on this host. */
  const configuredFolder = (value: string) => {
    const expanded = expandHomePath(value, home);
    if (!path.isAbsolute(expanded)) return null;
    const resolved = path.resolve(expanded);
    return isFilesystemRoot(resolved, path) ? null : resolved;
  };

  const enabled = setting.pipe(
    Effect.map((value) => value !== "" && configuredFolder(value) !== null),
  );

  const vaultRoot = Effect.fn("NotesVault.vaultRoot")(function* () {
    const value = yield* setting;
    if (value === "") return yield* new NotesVaultOffError();
    const folder = configuredFolder(value);
    if (folder === null) return yield* new NotesVaultFolderError({});
    const real = yield* fileSystem
      .realPath(folder)
      .pipe(Effect.mapError((cause) => new NotesVaultFolderError({ cause })));
    const info = yield* fileSystem
      .stat(real)
      .pipe(Effect.mapError((cause) => new NotesVaultFolderError({ cause })));
    if (info.type !== "Directory" || isFilesystemRoot(real, path)) {
      return yield* new NotesVaultFolderError({});
    }
    return real;
  });

  const insideVault = (root: string, real: string) => {
    if (real === root) return true;
    const relative = path.relative(root, real);
    return (
      relative !== "" &&
      !path.isAbsolute(relative) &&
      relative.split(path.sep).every((segment) => segment !== ".." && !segment.startsWith("."))
    );
  };

  // A link inside the vault may not lead out of it or into a dot folder, and none may be the note.
  const resolveNote = Effect.fn("NotesVault.resolveNote")(function* (
    root: string,
    notePath: string,
  ) {
    const segments = noteSegments(notePath);
    if (segments === null) return yield* new NotesVaultPathError({ path: notePath });
    const relative = segments.join("/");
    const refused = new NotesVaultPathError({ path: relative });
    for (let depth = segments.length; depth >= 0; depth--) {
      const candidate = path.join(root, ...segments.slice(0, depth));
      const entry = yield* fileSystem.lstat(candidate).pipe(Effect.option);
      if (Option.isNone(entry)) continue;
      if (depth === segments.length && entry.value.type !== "File") return yield* refused;
      const real = yield* fileSystem.realPath(candidate).pipe(Effect.mapError(() => refused));
      if (!insideVault(root, real)) return yield* refused;
      if (segments.slice(depth).some((segment) => UNSAFE_NAME.test(segment))) return yield* refused;
      return {
        relative,
        target: path.join(root, ...segments),
        exists: depth === segments.length,
      };
    }
    return yield* refused;
  });

  const readText = (target: string, relative: string) =>
    fileSystem
      .readFileString(target)
      .pipe(
        Effect.mapError(
          (cause) => new NotesVaultIoError({ operation: "read", path: relative, cause }),
        ),
      );

  // Obsidian and its sync skip dot-led files, so a half-written note never syncs. Writes hold `writes`.
  const writeNote = (target: string, contents: string) => {
    const folder = path.dirname(target);
    const temp = path.join(folder, `.${path.basename(target)}.tmp`);
    return fileSystem.makeDirectory(folder, { recursive: true }).pipe(
      Effect.andThen(
        fileSystem.writeFileString(temp, contents).pipe(
          Effect.andThen(fileSystem.rename(temp, target)),
          Effect.tapError(() => fileSystem.remove(temp).pipe(Effect.ignore)),
        ),
      ),
    );
  };

  /** Writes what `next` makes of the note, creating its folders; `read` reads what is there. */
  const update = Effect.fn("NotesVault.update")(function* <E>(
    notePath: string,
    next: (note: {
      readonly relative: string;
      readonly exists: boolean;
      readonly read: Effect.Effect<string, NotesVaultIoError>;
    }) => Effect.Effect<string, E>,
  ) {
    const root = yield* vaultRoot();
    return yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const note = yield* resolveNote(root, notePath);
        const contents = yield* next({
          relative: note.relative,
          exists: note.exists,
          read: readText(note.target, note.relative),
        });
        yield* writeNote(note.target, contents).pipe(
          Effect.mapError(
            (cause) => new NotesVaultIoError({ operation: "write", path: note.relative, cause }),
          ),
        );
        return { path: note.relative };
      }),
    );
  });

  const machine = environment.getDescriptor.pipe(
    Effect.map(({ label }) => ({
      label: oneLine(label) || "This machine",
      folder: safeName(label, TITLE_MAX_CHARS, "This machine"),
    })),
  );

  const search: NotesVault["Service"]["search"] = Effect.fn("NotesVault.search")(function* (input) {
    const root = yield* vaultRoot();
    const words = [...new Set(input.query.toLowerCase().split(/\s+/).filter(Boolean))];
    const limit = Math.min(
      Math.max(Math.trunc(input.limit ?? SEARCH_DEFAULT_LIMIT), 1),
      SEARCH_MAX_LIMIT,
    );
    const files: Array<ReadonlyArray<string>> = [];
    const folders: Array<ReadonlyArray<string>> = [[]];
    for (let next = folders.shift(); next !== undefined; next = folders.shift()) {
      const folder = next;
      const entries = yield* fileSystem
        .readDirectoryEntries(path.join(root, ...folder))
        .pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries) {
        // Links are skipped, so no walk leaves the vault or loops.
        if (entry.name.startsWith(".")) continue;
        if (entry.type === "Directory") folders.push([...folder, entry.name]);
        else if (entry.type === "File" && entry.name.toLowerCase().endsWith(".md")) {
          files.push([...folder, entry.name]);
        }
      }
      if (files.length >= SEARCH_MAX_FILES) break;
    }
    const matches = yield* Effect.forEach(
      files.slice(0, SEARCH_MAX_FILES),
      (segments) =>
        Effect.gen(function* () {
          const file = path.join(root, ...segments);
          const info = yield* fileSystem.stat(file);
          if (Number(info.size) > SEARCH_MAX_FILE_BYTES) return [];
          const notePath = segments.join("/");
          const content = yield* fileSystem.readFileString(file);
          const lowerPath = notePath.toLowerCase();
          const lowerContent = content.toLowerCase();
          let hits = 0;
          for (const word of words) {
            const count = occurrences(lowerPath, word) + occurrences(lowerContent, word);
            if (count === 0) return [];
            hits += count;
          }
          return [
            {
              note: { path: notePath, ...modifiedAt(info), lines: matchingLines(content, words) },
              hits,
              mtime: Option.match(info.mtime, { onNone: () => 0, onSome: (at) => at.getTime() }),
            },
          ];
        }).pipe(Effect.orElseSucceed(() => [])),
      { concurrency: 16 },
    );
    return {
      notes: matches
        .flat()
        .toSorted((a, b) => b.hits - a.hits || b.mtime - a.mtime)
        .slice(0, limit)
        .map(({ note }) => note),
    };
  });

  const read: NotesVault["Service"]["read"] = Effect.fn("NotesVault.read")(function* (input) {
    const root = yield* vaultRoot();
    const note = yield* resolveNote(root, input.path);
    if (!note.exists) return yield* new NotesVaultNoteNotFoundError({ path: note.relative });
    const failed = Effect.mapError(
      (cause: unknown) => new NotesVaultIoError({ operation: "read", path: note.relative, cause }),
    );
    const info = yield* fileSystem.stat(note.target).pipe(failed);
    const truncated = Number(info.size) > READ_MAX_BYTES;
    const content = truncated
      ? yield* Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fileSystem.open(note.target, { flag: "r" });
            const bytes = yield* file.readAlloc(READ_MAX_BYTES);
            // A character cut at the end decodes as U+FFFD.
            return new TextDecoder()
              .decode(Option.getOrElse(bytes, () => new Uint8Array()))
              .replace(/\uFFFD$/, "");
          }),
        ).pipe(failed)
      : yield* readText(note.target, note.relative);
    return { path: note.relative, content, truncated, ...modifiedAt(info) };
  });

  const write: NotesVault["Service"]["write"] = Effect.fn("NotesVault.write")(function* (input) {
    return yield* update(
      input.path,
      (note): Effect.Effect<string, NotesVaultNoteExistsError | NotesVaultIoError> => {
        if (!note.exists) return Effect.succeed(input.content);
        switch (input.mode) {
          case "create":
            return Effect.fail(new NotesVaultNoteExistsError({ path: note.relative }));
          case "replace":
            return Effect.succeed(input.content);
          case "append":
            return Effect.map(note.read, (existing) => appendLine(existing, input.content));
        }
      },
    );
  });

  const log: NotesVault["Service"]["log"] = Effect.fn("NotesVault.log")(function* (input) {
    const { label, folder } = yield* machine;
    const now = yield* DateTime.now;
    const parts = localParts(now);
    const day = localDay(now);
    const where = [input.context?.project, input.context?.thread]
      .map((value) => oneLine(value ?? ""))
      .filter((value) => value !== "")
      .join(" · ");
    const line = `- ${pad(parts.hour)}:${pad(parts.minute)} ${oneLine(input.entry)}${where === "" ? "" : ` (${where})`}`;
    return yield* update(`Daily/${folder}/${day}.md`, (note) =>
      note.exists
        ? Effect.map(note.read, (existing) => appendLine(existing, line))
        : Effect.succeed(`# ${day} · ${label}\n\n${line}`),
    );
  });

  const saveChatSummary: NotesVault["Service"]["saveChatSummary"] = Effect.fn(
    "NotesVault.saveChatSummary",
  )(function* (input) {
    const { label, folder } = yield* machine;
    const base = `Chats/${folder}/${localDay(input.settledAt)} ${safeName(input.title, TITLE_MAX_CHARS, "Chat")}`;
    const threadLine = `thread: ${yamlString(input.threadId)}`;
    const summary = input.summary.trim();
    const note = [
      "---",
      `machine: ${yamlString(label)}`,
      `project: ${yamlString(input.project)}`,
      threadLine,
      `settled: ${yamlString(DateTime.formatIso(input.settledAt))}`,
      "---",
      "",
      `# ${oneLine(input.title)}`,
      "",
      summary,
      "",
    ].join("\n");
    // Another chat of the same title settled that day keeps its note.
    const taken = yield* read({ path: `${base}.md` }).pipe(
      Effect.map(({ content }) => !content.includes(threadLine)),
      Effect.catchTags({ NotesVaultNoteNotFoundError: () => Effect.succeed(false) }),
    );
    const notePath = taken
      ? `${base} (${safeName(input.threadId, TITLE_MAX_CHARS, "chat").slice(-8)}).md`
      : `${base}.md`;
    // The user may have edited the note since the chat last settled, so it is only added to.
    const { hour, minute } = localParts(input.settledAt);
    const again = `\n# Settled again at ${pad(hour)}:${pad(minute)}\n\n${summary}\n`;
    return yield* update(notePath, ({ exists, read: existing }) =>
      exists
        ? Effect.map(existing, (text) => (text.includes(summary) ? text : appendLine(text, again)))
        : Effect.succeed(note),
    );
  });

  return NotesVault.of({ enabled, search, read, write, log, saveChatSummary });
});

export const layer = Layer.effect(NotesVault, make);
