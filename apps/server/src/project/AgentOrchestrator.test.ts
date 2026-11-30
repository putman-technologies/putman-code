import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import * as Persistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import { act, overview, conversation, directory, models } from "./AgentOrchestrator.ts";

it.layer(
  Layer.merge(Persistence.layerMemory, ProcessRunner.layer).pipe(
    Layer.provideMerge(NodeServices.layer),
  ),
)("AO project adapter", (it) => {
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "registers the server-side checkout, starts an orchestrator, and scopes session results to that checkout",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const sql = yield* SqlClient.SqlClient;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "putman-ao-" });
        const id = ProjectId.make("test-project");
        const root = home + "/Repo with spaces";
        yield* fs.makeDirectory(root);
        yield* fs.makeDirectory(home + "/.local/bin", { recursive: true });
        yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES(${id},'Demo',${root},'[]','1','1')`;
        const fixture = home + "/.local/bin/ao";
        yield* fs.writeFileString(
          fixture,
          `#!/usr/bin/env python3
import sys, json, pathlib
home=pathlib.Path(__file__).resolve().parents[2]
registered=home/"registered"
args=sys.argv[1:]
if args==["project","ls","--json"]:
 print(json.dumps({"projects":[{"id":"demo"}] if registered.exists() else []}))
elif args[:2]==["project","add"]:
 assert args[2:] == ["--path",str((home/"Repo with spaces").resolve()),"--name","Demo"]
 registered.touch()
elif args==["project","get","--json","--","demo"]:
 print(json.dumps({"project":{"id":"demo","path":str(home/"Repo with spaces")}}))
elif args==["session","ls","--all","--project","demo","--json"]:
 print(json.dumps({"data":[{"id":"1","projectId":"demo","role":"orchestrator","displayName":"Lead","status":"working","branch":"topic","prs":[{"number":3,"ci":"passing","review":"pending","threads":0}]},{"id":"2","projectId":"other","role":"worker"}]}))
elif args==["session","ls","--all","--json"]:
 print(json.dumps({"data":[{"id":"1","projectId":"demo","role":"orchestrator","displayName":"Lead"}]}))
elif args[:2]==["session","get"]:
 assert "--project" in args and args[args.index("--project")+1]=="demo"
 print(json.dumps({"session":{"id":args[-1],"projectId":"demo" if args[-1]=="1" else "other","displayName":"Lead","mode":"chat","status":"idle"},"transcript":{"entries":[{"sequence":1,"kind":"message","role":"user","text":"hello"},{"sequence":2,"kind":"activity","activityKind":"approval","status":"pending","summary":"List sessions","requestId":"0","detail":{"input":{"command":"ao session ls"},"decisions":[{"id":"accept","label":"Allow once"}]}}],"hasMoreBefore":False}}))
elif args==["status","--json"]:
 print(json.dumps({"state":"ready","port":12345}))
elif args==["agent","ls","--json"]:
 print(json.dumps({"installed":[{"id":"codex","label":"Codex"}]}))
elif args[:2]==["session","switch"]:
 (home/"switch.json").write_text(json.dumps(args))
elif args[0]=="send":
 (home/"sent.json").write_text(json.dumps(args))
elif args[0]=="spawn":
 (home/"args.json").write_text(json.dumps(args))
else:
 sys.exit(3)
`,
        );
        yield* fs.chmod(fixture, 0o700);
        yield* Effect.gen(function* () {
          assert.deepEqual(yield* overview(id), { registered: false, sessions: [] });
          assert.match(
            (yield* Effect.flip(act(id, { kind: "start", name: "Lead", prompt: "Do work" })))
              .message,
            /Register/,
          );
          yield* act(id, { kind: "register" });
          yield* act(id, { kind: "register" });
          const prompt = "Investigate the issue. Preserve 'quotes', $PATH and newline\n--issue";
          yield* act(id, { kind: "start", name: "Lead", prompt });
          assert.deepEqual(JSON.parse(yield* fs.readFileString(home + "/args.json")), [
            "spawn",
            "--kind",
            "orchestrator",
            "--project",
            "demo",
            "--mode",
            "chat",
            "--permission",
            "default",
            "--name",
            "Lead",
            "--prompt",
            prompt,
          ]);
          assert.deepEqual(yield* overview(id), {
            registered: true,
            sessions: [
              {
                id: "1",
                name: "Lead",
                role: "orchestrator",
                status: "working",
                branch: "topic",
                pullRequests: [{ number: 3, ci: "passing", review: "pending" }],
              },
            ],
          });
          assert.deepEqual(yield* directory(), [
            {
              projectId: id,
              id: "1",
              name: "Lead",
              role: "orchestrator",
              agent: "",
              status: "unknown",
            },
          ]);
          const chat = yield* conversation(id, "1");
          assert.deepEqual(chat.messages, [{ sequence: 1, role: "user", text: "hello" }]);
          assert.deepEqual(chat.requests, [
            {
              kind: "approval",
              requestId: "0",
              summary: "List sessions",
              command: "ao session ls",
              decisions: [{ id: "accept", label: "Allow once" }],
            },
          ]);
          const calls: string[] = [];
          const fakeFetch: typeof globalThis.fetch = async (url, init) => {
            const path = new URL(String(url)).pathname;
            calls.push(path);
            if (path === "/api/v1/agents/codex/models")
              return Response.json({ models: [{ id: "fixture-small", label: "Small" }] });
            assert.strictEqual(path, "/api/v1/sessions/1/conversation/approvals/0/resolve");
            assert.strictEqual(init?.method, "POST");
            assert.deepEqual(JSON.parse(String(init.body)), { decisionId: "accept" });
            return new Response(null, { status: 204 });
          };
          const resolve = (sessionId: string) =>
            act(id, {
              kind: "resolveApproval",
              sessionId,
              requestId: "0",
              decisionId: "accept",
            }).pipe(Effect.provideService(FetchHttpClient.Fetch, fakeFetch));
          yield* Effect.flip(resolve("foreign"));
          assert.deepEqual(calls, []);
          yield* resolve("1");
          const inventory = yield* models(id).pipe(
            Effect.provideService(FetchHttpClient.Fetch, fakeFetch),
          );
          assert.deepEqual(inventory.agents, [
            { agent: "codex", label: "Codex", models: [{ id: "fixture-small", label: "Small" }] },
          ]);
          const choice = { agent: "codex", model: "fixture-small" } as const;
          yield* Effect.flip(act(id, { kind: "switchModel", sessionId: "foreign", choice }));
          assert.isFalse(yield* fs.exists(home + "/switch.json"));
          yield* act(id, { kind: "switchModel", sessionId: "1", choice });
          assert.deepEqual(JSON.parse(yield* fs.readFileString(home + "/switch.json")), [
            "session",
            "switch",
            "--model",
            "fixture-small",
            "--",
            "1",
            "codex",
          ]);
          yield* act(id, { kind: "start", name: "Coordinator", prompt, choice });
          assert.deepEqual(JSON.parse(yield* fs.readFileString(home + "/args.json")).slice(-4), [
            "--agent",
            "codex",
            "--model",
            "fixture-small",
          ]);
          assert.match((yield* Effect.flip(conversation(id, "foreign"))).message, /project/);
          yield* Effect.flip(act(id, { kind: "message", sessionId: "foreign", text: "hello" }));
          assert.isFalse(yield* fs.exists(home + "/sent.json"));
          yield* act(id, { kind: "message", sessionId: "1", text: "hello" });
          assert.deepEqual(JSON.parse(yield* fs.readFileString(home + "/sent.json")), [
            "send",
            "--session",
            "1",
            "--message",
            "hello",
          ]);
          yield* sql`UPDATE projection_projects SET deleted_at='2' WHERE project_id=${id}`;
          assert.match((yield* Effect.flip(overview(id))).message, /no longer available/);
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      }),
  );
});
