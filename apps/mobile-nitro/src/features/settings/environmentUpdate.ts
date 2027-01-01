import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import { CLI_RELEASE_INDEX_URL, cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { m } from "../../i18n/messages.ts";
import { newerRelease, Release } from "./environmentUpdate.logic.ts";

export class ReleaseNotFoundError extends Schema.TaggedError<ReleaseNotFoundError>()(
  "ReleaseNotFoundError",
  { channel: Schema.String },
) {
  override get message() {
    return m(msg`No ${{ channel: this.channel }} release was found.`);
  }
}

const findEnvironmentUpdate = Effect.fn("NitroSettings.findEnvironmentUpdate")(function* (
  currentVersion: string,
) {
  const releases = yield* HttpClient.get(CLI_RELEASE_INDEX_URL).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Release))),
  );
  const result = newerRelease(currentVersion, releases);
  if (result === undefined) {
    return yield* new ReleaseNotFoundError({ channel: cliReleaseChannelOf(currentVersion) });
  }
  return result;
});

export const checkEnvironmentUpdate = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:settings:check-environment-update",
  concurrency: { mode: "singleFlight", key: (version: string) => version },
  execute: (currentVersion: string) =>
    findEnvironmentUpdate(currentVersion).pipe(Effect.timeout("20 seconds")),
});
