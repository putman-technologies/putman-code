import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProcessRunner from "../processRunner.ts";
import { requestLyd } from "./lydWorker.ts";

it.layer(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "Lyd transport",
  (it) => {
    it.effect("reads the selected VPS user's worker over stdin and validates its response", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "putman-lyd-fixture-" });
        const directory = home + "/.local/share/putmancode-assistant";
        yield* fs.makeDirectory(directory, { recursive: true });
        const worker = directory + "/worker.py";
        yield* fs.writeFileString(
          worker,
          `import sys,json
assert sys.argv[1:] == ["request"]
assert json.load(sys.stdin) == {"kind":"state","before":3}
print(json.dumps(dict(running=True, alwaysOn=True, older=False, phone=False, tasks=[])))
`,
        );
        const read = requestLyd({ kind: "state", before: 3 }).pipe(
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
        assert.deepEqual(yield* read, {
          running: true,
          alwaysOn: true,
          older: false,
          phone: false,
          tasks: [],
        });
        yield* fs.writeFileString(worker, "print('unrecognized')\n");
        assert.equal(
          (yield* Effect.flip(read)).message,
          "The VPS returned an unreadable Lyd response.",
        );
      }),
    );
  },
);
