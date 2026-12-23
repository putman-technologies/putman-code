import { assert, it } from "@effect/vitest";
import { ProjectId, SecondBrainError } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as Persistence from "../persistence/Sqlite.ts";
import * as Brain from "./SecondBrain.ts";
import { brainProjectDirectory } from "./secondBrainFiles.ts";

const addProject = Effect.fn("test.addProject")(function* (id: ProjectId, enabled = true) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at,second_brain_enabled)
    VALUES(${id},${"Project " + id},'/repo','[]','1','1',${enabled ? 1 : 0})`;
  yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
    VALUES(${id + "-chat"},${id},${"Chat in " + id},'codex','approval-required','default','1','1','{}')`;
});
const addMessage = Effect.fn("test.addMessage")(function* (
  project: ProjectId,
  id: string,
  text: string,
  attachments: unknown[] = [],
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
    VALUES(${id},${project + "-chat"},'user',0,${id},${id},${JSON.stringify({ text, attachments, createdBy: "user" })})`;
});
const isSecondBrainError = Schema.is(SecondBrainError);
const failure = <A, E>(effect: Effect.Effect<A, E, never>) =>
  Effect.flip(effect).pipe(
    Effect.map((error) => (isSecondBrainError(error) ? error.reason : error)),
  );

it.layer(
  Brain.layer.pipe(
    Layer.provideMerge(
      Layer.merge(
        Persistence.layerMemory,
        ServerConfig.layerTest("/", { prefix: "putman-brain-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  ),
)("Second Brain", (it) => {
  it.effect(
    "remembers selected project history, preserves uploads and pauses capture and recall independently",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const first = ProjectId.make("first"),
          other = ProjectId.make("other");
        for (const id of [first, other]) {
          yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES(${id},${id},'/repo','[]','1','1')`;
          yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES(${id},${id},'test','codex','approval-required','default','1','1','{}')`;
        }
        const write = (
          id: string,
          thread: string,
          role: string,
          text: string,
          attachments: unknown[] = [],
          streaming = 0,
        ) => sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
      VALUES(${id},${thread},${role},${streaming},'1','1',${JSON.stringify({ text, attachments, createdBy: role === "assistant" ? "agent" : "user" })})`;
        const attachment = {
          type: "file",
          id: "first-12345678-1234-1234-1234-123456789abc-pdf",
          name: "plan.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
        };
        const second = {
          ...attachment,
          id: "first-12345678-1234-1234-1234-123456789abd-pdf",
          name: "later.pdf",
        };
        const bytes = new Uint8Array([0, 1, 255, 0]);
        yield* fs.writeFile(config.attachmentsDir + "/" + attachment.id + ".pdf", bytes);
        yield* write("upload", first, "user", "See https://example.invalid/OneDrive/report", [
          second,
          attachment,
        ]);
        yield* write("excluded", other, "assistant", "private");
        assert.deepEqual(yield* Brain.recall(first, ""), { enabled: false, entries: [] });
        yield* sql`UPDATE projection_projects SET second_brain_enabled=1 WHERE project_id=${first}`;
        yield* write("reply", first, "assistant", "Prefer the blue theme", [], 1);
        assert.lengthOf((yield* Brain.recall(first, "blue")).entries, 0);
        yield* sql`UPDATE orchestration_v2_projection_messages SET streaming=0 WHERE message_id='reply'`;
        assert.lengthOf((yield* Brain.recall(first, "blue")).entries, 1);
        assert.lengthOf((yield* Brain.recall(first, "private")).entries, 0);
        const entries = (yield* Brain.recall(first, "")).entries;
        assert.lengthOf(entries, 2);
        assert.deepEqual((yield* Brain.recall(first, "", 1, 1)).entries, entries.slice(1));
        assert.isEmpty((yield* Brain.recall(first, "", 2, 1)).entries);
        yield* Effect.gen(function* () {
          const preserve = yield* Brain.PreserveSources;
          yield* preserve.beforeRemoval("attachment", [attachment.id]);
          // A source that cannot be copied must not block the removal that asked for it.
          yield* preserve.beforeRemoval("attachment", [second.id]);
        }).pipe(Effect.provide(Brain.preservation));
        yield* fs.remove(config.attachmentsDir + "/" + attachment.id + ".pdf");
        yield* Brain.capturePending();
        const partial = (yield* Brain.recall(first, "OneDrive")).entries[0]!;
        assert.isTrue(partial.filesPending);
        assert.deepEqual(
          partial.copies.map((copy) => copy.name),
          ["plan.pdf"],
        );
        yield* fs.writeFile(config.attachmentsDir + "/" + second.id + ".pdf", bytes);
        yield* sql`UPDATE second_brain_entries SET next_attempt=0 WHERE source_id='upload'`;
        yield* Brain.capturePending();
        const saved = (yield* Brain.recall(first, "OneDrive")).entries[0]!;
        assert.isFalse(saved.filesPending);
        assert.deepEqual(
          saved.copies.map((copy) => copy.name),
          ["later.pdf", "plan.pdf"],
        );
        assert.deepEqual(yield* fs.readFile(saved.copies[0]!.path), bytes);
        // The production projection stores parentCheckpointId inside the checkpoint payload.
        const checkpoint = (id: string, ordinal: number, parent: string | null) => sql`
          INSERT INTO orchestration_v2_projection_checkpoints(checkpoint_id,thread_id,scope_id,node_id,ordinal_within_scope,status,captured_at,payload_json)
          VALUES(${id},${first},'scope','node',${ordinal},'ready','1',${JSON.stringify({
            ref: "refs/t3/orchestration-v2/checkpoints/scope/ordinal/" + ordinal,
            parentCheckpointId: parent,
            files: parent ? [{ path: "output.pdf" }] : [],
          })})`;
        yield* checkpoint("base", 0, null);
        yield* checkpoint("result", 1, "base");
        const [record] =
          yield* sql`SELECT parent_ref FROM second_brain_entries WHERE kind='checkpoint' AND source_id='result'`;
        assert.strictEqual(
          record?.parent_ref,
          "refs/t3/orchestration-v2/checkpoints/scope/ordinal/0",
        );
        yield* sql`UPDATE projection_projects SET second_brain_enabled=0 WHERE project_id=${first}`;
        yield* write("paused", first, "user", "this is paused");
        assert.isFalse((yield* Brain.recall(first, "")).enabled);
        assert.deepEqual(
          yield* sql`SELECT source_id FROM second_brain_entries WHERE source_id IN ('paused','excluded')`,
          [],
        );
      }),
  );

  it.effect(
    "links notes to notes, chats, saved files and tags, and keeps links through a rename",
    () =>
      Effect.gen(function* () {
        const brain = yield* Brain.SecondBrain;
        const sql = yield* SqlClient.SqlClient;
        const projectId = ProjectId.make("notes");
        yield* addProject(projectId);
        yield* addMessage(projectId, "kickoff", "Kickoff notes");
        yield* sql`INSERT INTO second_brain_copies(project_id,kind,source_id,name,file_key)
        VALUES(${projectId},'user','kickoff','brief.pdf','key')`;
        const plan = yield* brain.saveNote({
          projectId,
          noteId: null,
          title: "  Launch   plan ",
          body: "See [[Research]], [[Ideas]], [[chat:notes-chat|kickoff]] and [[file:brief.pdf]] #launch",
        });
        assert.strictEqual(plan.title, "Launch plan");
        const research = yield* brain.saveNote({
          projectId,
          noteId: null,
          title: "Research",
          body: "#Launch findings",
        });
        const view = yield* brain.graph(projectId);
        const ids = (kind: string) =>
          view.edges
            .filter((edge) => edge.kind === kind)
            .map((edge) => `${edge.source} -> ${edge.target}`)
            .toSorted();
        assert.deepStrictEqual(ids("link"), [
          `note:${plan.noteId} -> chat:notes-chat`,
          `note:${plan.noteId} -> file:brief.pdf`,
          `note:${plan.noteId} -> ghost:ideas`,
          `note:${plan.noteId} -> note:${research.noteId}`,
        ]);
        assert.deepStrictEqual(
          ids("tag"),
          [`note:${plan.noteId} -> tag:launch`, `note:${research.noteId} -> tag:launch`].toSorted(),
        );
        assert.deepStrictEqual(ids("chat"), ["project -> chat:notes-chat"]);
        assert.deepStrictEqual(ids("file"), ["chat:notes-chat -> file:brief.pdf"]);
        const node = (id: string) => view.nodes.find((candidate) => candidate.id === id);
        assert.include(node("chat:notes-chat"), {
          label: "Chat in notes",
          missing: false,
          count: 1,
        });
        assert.include(node("ghost:ideas"), { kind: "note", label: "Ideas", missing: true });
        assert.include(node("tag:launch"), { count: 2 });

        const renamed = yield* brain.saveNote({
          projectId,
          noteId: research.noteId,
          title: "Market research",
          body: "#Launch findings",
        });
        assert.strictEqual(
          (yield* brain.note({ projectId, noteId: plan.noteId })).body,
          "See [[Market research]], [[Ideas]], [[chat:notes-chat|kickoff]] and [[file:brief.pdf]] #launch",
        );
        assert.isTrue(
          (yield* brain.graph(projectId)).edges.some(
            (edge) =>
              edge.source === `note:${plan.noteId}` && edge.target === `note:${renamed.noteId}`,
          ),
        );
        const save = (title: string) =>
          brain.saveNote({ projectId, noteId: null, title, body: "" });
        assert.strictEqual(yield* failure(save("market RESEARCH")), "title-taken");
        assert.strictEqual(yield* failure(save("../escape|")), "invalid-title");

        yield* brain.deleteNote({ projectId, noteId: renamed.noteId });
        assert.strictEqual(
          yield* failure(brain.note({ projectId, noteId: renamed.noteId })),
          "not-found",
        );
        assert.isTrue(
          (yield* brain.graph(projectId)).nodes.some(
            (candidate) => candidate.id === "ghost:market research" && candidate.missing,
          ),
        );
        yield* sql`UPDATE projection_projects SET second_brain_enabled=0 WHERE project_id=${projectId}`;
        assert.strictEqual(yield* failure(save("Paused")), "disabled");
        assert.isFalse((yield* brain.graph(projectId)).enabled);
      }),
  );

  it.effect("refuses a note save made from a version that changed since", () =>
    Effect.gen(function* () {
      const brain = yield* Brain.SecondBrain;
      const projectId = ProjectId.make("versions");
      yield* addProject(projectId);
      const opened = yield* brain.saveNote({ projectId, noteId: null, title: "Plan", body: "v1" });
      const linking = yield* brain.saveNote({
        projectId,
        noteId: null,
        title: "Index",
        body: "See [[Plan]]",
      });
      const edit = (body: string, baseUpdatedAt?: string) =>
        brain.saveNote({
          projectId,
          noteId: opened.noteId,
          title: "Plan",
          body,
          ...(baseUpdatedAt === undefined ? {} : { baseUpdatedAt }),
        });

      // Two windows open the note; the first saves. The clock has not moved, yet the version did.
      const first = yield* edit("from window A", opened.updatedAt);
      assert.notStrictEqual(first.updatedAt, opened.updatedAt);
      const refused = yield* Effect.flip(edit("from window B", opened.updatedAt));
      assert.deepStrictEqual(
        isSecondBrainError(refused)
          ? { reason: refused.reason, current: refused.current }
          : refused,
        { reason: "conflict", current: first },
      );
      assert.strictEqual(
        (yield* brain.note({ projectId, noteId: opened.noteId })).body,
        "from window A",
      );

      // Keeping window B's version saves over the version the conflict reported.
      const kept = yield* edit("from window B", first.updatedAt);
      assert.strictEqual(kept.body, "from window B");
      // A save without a base (an agent, or an older app) still overwrites.
      assert.strictEqual((yield* edit("from an agent")).body, "from an agent");

      // Renaming a note rewrites links in other notes, which counts as a change to them.
      yield* brain.saveNote({ projectId, noteId: opened.noteId, title: "Roadmap", body: "" });
      assert.strictEqual(
        yield* failure(
          brain.saveNote({
            projectId,
            noteId: linking.noteId,
            title: "Index",
            body: "See [[Plan]] again",
            baseUpdatedAt: linking.updatedAt,
          }),
        ),
        "conflict",
      );
    }),
  );

  it.effect("searches notes and saved chats across every enabled project", () =>
    Effect.gen(function* () {
      const brain = yield* Brain.SecondBrain;
      const alpha = ProjectId.make("alpha"),
        beta = ProjectId.make("beta"),
        paused = ProjectId.make("paused");
      yield* addProject(alpha);
      yield* addProject(beta);
      yield* addProject(paused, false);
      yield* addMessage(alpha, "alpha-message", "The quarterly budget is approved");
      yield* addMessage(paused, "paused-message", "Budget in a paused project");
      yield* brain.saveNote({ projectId: beta, noteId: null, title: "Budget", body: "Numbers" });
      const everywhere = yield* brain.search({ query: "BUDGET", projectId: null, limit: 10 });
      assert.deepStrictEqual(
        everywhere.hits.map((hit) => [hit.projectId, hit.kind, hit.title]).toSorted(),
        [
          ["alpha", "entry", "Chat in alpha"],
          ["beta", "note", "Budget"],
        ],
      );
      const one = yield* brain.search({ query: "budget", projectId: alpha, limit: 10 });
      assert.deepStrictEqual(
        one.hits.map((hit) => hit.sourceId),
        ["alpha-message"],
      );
      const page = yield* brain.search({ query: "budget", projectId: null, limit: 1 });
      assert.isTrue(page.hasMore);
    }),
  );

  it.effect("clears a project's saved data and purges a deleted project's files", () =>
    Effect.gen(function* () {
      const brain = yield* Brain.SecondBrain;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const kept = ProjectId.make("kept"),
        cleared = ProjectId.make("cleared");
      const upload = (project: ProjectId, uuid: string) =>
        Effect.gen(function* () {
          const attachment = {
            type: "file",
            id: `${project}-chat-12345678-1234-1234-1234-${uuid}-pdf`,
            name: `${project}.pdf`,
            mimeType: "application/pdf",
            sizeBytes: 2,
          };
          yield* fs.writeFile(
            `${config.attachmentsDir}/${attachment.id}.pdf`,
            new Uint8Array([1, 2]),
          );
          yield* addMessage(project, `${project}-${uuid}`, "with a file", [attachment]);
        });
      for (const project of [kept, cleared]) {
        yield* addProject(project);
        yield* upload(project, "000000000001");
        yield* upload(project, "000000000002");
        yield* brain.saveNote({ projectId: project, noteId: null, title: "Note", body: "#tag" });
      }
      yield* Brain.capturePending();
      const savedFiles = (project: ProjectId) =>
        brain
          .browse({ projectId: project, query: "", offset: 0 })
          .pipe(Effect.map((page) => page.entries.flatMap((entry) => entry.files)));
      assert.lengthOf(yield* savedFiles(kept), 2);
      const directory = (project: ProjectId) => brainProjectDirectory(config.stateDir, project);
      const fileCount = (project: ProjectId) =>
        fs.readDirectory(directory(project)).pipe(
          Effect.map((names) => names.length),
          Effect.orElseSucceed(() => 0),
        );
      const rows = (project: ProjectId) =>
        sql<{ count: number }>`SELECT
          (SELECT count(*) FROM second_brain_entries WHERE project_id=${project}) +
          (SELECT count(*) FROM second_brain_copies WHERE project_id=${project}) +
          (SELECT count(*) FROM second_brain_notes WHERE project_id=${project}) +
          (SELECT count(*) FROM second_brain_links WHERE project_id=${project}) AS count`.pipe(
          Effect.map(([row]) => row?.count),
        );

      yield* brain.deleteEntry({ projectId: kept, kind: "user", sourceId: "kept-000000000001" });
      assert.deepStrictEqual(yield* savedFiles(kept), ["kept.pdf"]);
      assert.strictEqual(yield* fileCount(kept), 1);

      yield* brain.clear(cleared);
      assert.strictEqual(yield* rows(cleared), 0);
      assert.strictEqual(yield* fileCount(cleared), 0);
      assert.isAbove((yield* rows(kept)) ?? 0, 0);

      yield* sql`UPDATE projection_projects SET deleted_at='2' WHERE project_id=${kept}`;
      assert.strictEqual(yield* rows(kept), 0);
      assert.strictEqual(yield* fileCount(kept), 1);
      yield* Brain.processPurges();
      assert.isFalse(yield* fs.exists(directory(kept)));
      assert.deepStrictEqual(yield* sql`SELECT * FROM second_brain_purges`, []);
    }),
  );
});
