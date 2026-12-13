import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { AssistantState, AssistantAction, WorkspacePageError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProcessRunner from "../processRunner.ts";

declare const __PUTMANCODE_LYD_WORKER__: string;
const encodeAction = Schema.encodeEffect(Schema.fromJsonString(AssistantAction));
const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(AssistantState));

export const requestLyd = Effect.fn("Lyd.request")(function* (action: AssistantAction) {
  if ((yield* HostProcess.Platform) !== "linux") {
    return yield* new WorkspacePageError({ message: "Choose the Linux VPS that hosts Lyd." });
  }
  const runner = yield* ProcessRunner.ProcessRunner;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const directory = path.join(
    yield* HostProcess.HomeDirectory,
    ".local/share/putmancode-assistant",
  );
  const worker = path.join(directory, "worker.py");
  if (action.kind === "connect") {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const source =
          typeof __PUTMANCODE_LYD_WORKER__ === "string"
            ? __PUTMANCODE_LYD_WORKER__
            : yield* fs.readFileString(
                yield* path.fromFileUrl(
                  new URL("../../../desktop/resources/assistant/worker.py", import.meta.url),
                ),
              );
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
        const temporary = yield* fs.makeTempDirectoryScoped({ directory, prefix: ".lyd-" });
        const staged = path.join(temporary, "worker.py");
        yield* fs.writeFileString(staged, source, { mode: 0o600 });
        yield* fs.rename(staged, worker);
      }),
    ).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the message is the user-facing reason.
          new WorkspacePageError({
            message: "Lyd could not install its worker in the VPS user's home.",
          }),
      ),
    );
  }
  const input = yield* encodeAction(action).pipe(
    Effect.mapError(
      // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the message is the user-facing reason.
      () => new WorkspacePageError({ message: "Lyd could not encode this request." }),
    ),
  );
  const reply = yield* runner
    .run({
      command: "/usr/bin/python3",
      args: [worker, "request"],
      stdin: input,
      timeout: "75 seconds",
      maxOutputBytes: 2 * 1024 * 1024,
    })
    .pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the message is the user-facing reason.
          new WorkspacePageError({
            message: "The Lyd worker could not be reached. Check the VPS connection.",
          }),
      ),
    );
  if (reply.code !== 0) {
    // Only return known setup guidance. Worker output can contain private task or notification data.
    const message = reply.stderr.includes("codex login")
      ? "Install Codex on the VPS and sign in as the user running PutmanCode."
      : reply.stderr.includes("systemctl")
        ? "Lyd needs a running systemd user session on the VPS."
        : "Lyd could not complete the request. Connect the worker and check its status.";
    return yield* new WorkspacePageError({ message });
  }
  return yield* decodeState(reply.stdout).pipe(
    Effect.mapError(
      // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the message is the user-facing reason.
      () => new WorkspacePageError({ message: "The VPS returned an unreadable Lyd response." }),
    ),
  );
});
