import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as NotesVault from "./NotesVault.ts";

const box = descriptorOf("environment-box", "Box: one");

const vaultIn = Effect.fn("test.vaultIn")(function* (notesVaultPath: string) {
  return yield* NotesVault.NotesVault.pipe(
    Effect.provide(
      NotesVault.layer.pipe(
        Layer.provide(ServerSettings.layerTest({ notesVaultPath })),
        Layer.provide(
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(box.environmentId),
            getDescriptor: Effect.succeed(box),
          }),
        ),
      ),
    ),
  );
});

const setup = Effect.fn("test.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-notes-vault-" });
  const dir = path.join(root, "vault");
  const outside = path.join(root, "outside");
  yield* fs.makeDirectory(dir);
  yield* fs.makeDirectory(outside);
  const put = (relative: string, content: string) =>
    fs
      .makeDirectory(path.dirname(path.join(dir, relative)), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(path.join(dir, relative), content)));
  return { fs, path, dir, outside, put, vault: yield* vaultIn(dir) };
});

const failureTag = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error._tag),
  );

it.layer(NodeServices.layer)("NotesVault", (it) => {
  describe("paths", () => {
    it.effect("keeps notes inside the vault, out of dot folders and off symlinks", () =>
      Effect.gen(function* () {
        const { fs, path, dir, outside, vault } = yield* setup();
        yield* fs.symlink(outside, path.join(dir, "escape"));
        yield* fs.writeFileString(path.join(outside, "secret.md"), "outside");
        yield* fs.symlink(path.join(outside, "secret.md"), path.join(dir, "linked.md"));
        for (const notePath of [
          "../outside/x",
          "a/../../x",
          "/etc/passwd",
          "a//b",
          ".obsidian/workspace",
          "notes/.trash/x",
          "notes.txt",
          "a\\..\\b",
          "C:/x",
          "escape/x",
          "linked.md",
        ]) {
          assert.equal(
            yield* failureTag(vault.write({ path: notePath, content: "x", mode: "replace" })),
            "NotesVaultPathError",
            notePath,
          );
        }
        assert.equal(yield* failureTag(vault.read({ path: "linked" })), "NotesVaultPathError");
        assert.deepEqual(yield* fs.readDirectory(outside), ["secret.md"]);
        assert.deepEqual(
          yield* vault.write({ path: "Projects/Release v2.0", content: "x", mode: "create" }),
          { path: "Projects/Release v2.0.md" },
        );
      }),
    );

    it.effect("fails with a typed error while no vault folder is usable", () =>
      Effect.gen(function* () {
        const { path, dir } = yield* setup();
        const read = (vault: NotesVault.NotesVault["Service"]) => vault.read({ path: "x" });
        assert.equal(yield* failureTag(read(yield* vaultIn(""))), "NotesVaultOffError");
        assert.equal(yield* failureTag(read(yield* vaultIn("relative"))), "NotesVaultFolderError");
        assert.equal(
          yield* failureTag(read(yield* vaultIn(path.join(dir, "missing")))),
          "NotesVaultFolderError",
        );
        assert.isFalse(yield* (yield* vaultIn("")).enabled);
        assert.isTrue(yield* (yield* vaultIn(dir)).enabled);
      }),
    );
  });

  it.effect("creates, replaces and appends notes", () =>
    Effect.gen(function* () {
      const { put, vault } = yield* setup();
      const read = vault.read({ path: "Decisions/db" }).pipe(Effect.map((note) => note.content));
      yield* vault.write({ path: "Decisions/db", content: "Use SQLite.", mode: "create" });
      assert.equal(
        yield* failureTag(vault.write({ path: "Decisions/db.md", content: "x", mode: "create" })),
        "NotesVaultNoteExistsError",
      );
      yield* vault.write({ path: "Decisions/db", content: "- WAL on", mode: "append" });
      assert.equal(yield* read, "Use SQLite.\n- WAL on");
      yield* vault.write({ path: "Decisions/db", content: "Use Postgres.\n", mode: "replace" });
      yield* vault.write({ path: "Decisions/db", content: "- pooled", mode: "append" });
      assert.equal(yield* read, "Use Postgres.\n- pooled");
      yield* vault.write({ path: "Inbox", content: "first", mode: "append" });
      assert.equal((yield* vault.read({ path: "Inbox.md" })).content, "first");

      // A name Windows refuses may be read and edited where the user made it, never created.
      yield* put("What is WAL?.md", "A log.");
      yield* vault.write({ path: "What is WAL?", content: "Keep it on.", mode: "append" });
      assert.equal((yield* vault.read({ path: "What is WAL?.md" })).content, "A log.\nKeep it on.");
      assert.equal(
        yield* failureTag(vault.write({ path: "Why?", content: "x", mode: "create" })),
        "NotesVaultPathError",
      );
    }),
  );

  it.effect("finds notes matching every word, most matches first, then the newest", () =>
    Effect.gen(function* () {
      const { fs, path, dir, outside, put, vault } = yield* setup();
      yield* put("old.md", "Postgres pooling: pgbouncer.\nPostgres again.");
      yield* put("new.md", "We chose postgres pooling.");
      yield* put("newer.md", "Postgres pooling, decided.");
      yield* put("only-one-word.md", "Postgres only.");
      yield* put(".obsidian/postgres.md", "postgres pooling");
      yield* put("notes/.trash/postgres.md", "postgres pooling");
      yield* fs.writeFileString(path.join(outside, "linked.md"), "postgres pooling");
      yield* fs.symlink(outside, path.join(dir, "linked"));
      yield* fs.utimes(path.join(dir, "new.md"), 1_000, 1_000);
      yield* fs.utimes(path.join(dir, "newer.md"), 2_000, 2_000);
      const { notes } = yield* vault.search({ query: "  POSTGRES  pooling " });
      assert.deepEqual(
        notes.map((note) => note.path),
        ["old.md", "newer.md", "new.md"],
      );
      assert.deepEqual(notes[0]?.lines, ["Postgres pooling: pgbouncer.", "Postgres again."]);
      assert.deepEqual(
        (yield* vault.search({ query: "postgres", limit: 1 })).notes.map((note) => note.path),
        ["old.md"],
      );
    }),
  );

  it.effect("logs to this machine's daily note in local time", () =>
    Effect.gen(function* () {
      const { vault } = yield* setup();
      const at = DateTime.makeUnsafe("2026-12-31T15:04:00.000Z");
      yield* TestClock.setTime(DateTime.toEpochMillis(at));
      const local = DateTime.toParts(DateTime.setZone(at, DateTime.zoneMakeLocal()));
      const pad = (value: number) => String(value).padStart(2, "0");
      const day = `${local.year}-${pad(local.month)}-${pad(local.day)}`;
      const time = `${pad(local.hour)}:${pad(local.minute)}`;
      const logged = yield* vault.log({
        entry: "Shipped the\nvault tools.",
        context: { project: "Stoke", thread: "Notes vault" },
      });
      assert.deepEqual(logged, { path: `Daily/Box- one/${day}.md` });
      yield* vault.log({ entry: "Fixed CI." });
      assert.equal(
        (yield* vault.read(logged)).content,
        `# ${day} · Box: one\n\n- ${time} Shipped the vault tools. (Stoke · Notes vault)\n- ${time} Fixed CI.`,
      );
    }),
  );

  it.effect("keeps one summary note per settled chat", () =>
    Effect.gen(function* () {
      const { vault } = yield* setup();
      const settledAt = DateTime.makeUnsafe("2026-12-31T15:04:00.000Z");
      const local = DateTime.toParts(DateTime.setZone(settledAt, DateTime.zoneMakeLocal()));
      const pad = (value: number) => String(value).padStart(2, "0");
      const base = `Chats/Box- one/${local.year}-${pad(local.month)}-${pad(local.day)} Fix- login`;
      const save = (threadId: string, summary: string) =>
        vault.saveChatSummary({
          threadId: ThreadId.make(threadId),
          title: "Fix: login",
          project: 'Acme "web"',
          settledAt,
          summary,
        });
      assert.deepEqual(yield* save("thread:first-chat", "## Done\n- One."), {
        path: `${base}.md`,
      });
      assert.equal(
        (yield* vault.read({ path: `${base}.md` })).content,
        [
          "---",
          'machine: "Box: one"',
          'project: "Acme \\"web\\""',
          'thread: "thread:first-chat"',
          'settled: "2026-12-31T15:04:00.000Z"',
          "---",
          "",
          "# Fix: login",
          "",
          "## Done",
          "- One.",
          "",
        ].join("\n"),
      );
      assert.deepEqual(yield* save("thread:other-chat", "Other."), {
        path: `${base} (her-chat).md`,
      });

      const { content } = yield* vault.read({ path: `${base}.md` });
      const edited = `${content}\nMy own note.`;
      yield* vault.write({ path: `${base}.md`, content: edited, mode: "replace" });
      const settledAgain = `${edited}\n\n# Settled again at ${pad(local.hour)}:${pad(local.minute)}\n\nTwo.\n`;
      for (const _ of ["new summary", "same summary"]) {
        assert.deepEqual(yield* save("thread:first-chat", "Two."), { path: `${base}.md` });
        assert.equal((yield* vault.read({ path: `${base}.md` })).content, settledAgain);
      }
    }),
  );
});
