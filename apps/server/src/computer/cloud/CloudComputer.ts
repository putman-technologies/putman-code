import {
  type CloudComputerSettings,
  type ComputerAction,
  ComputerToolError,
  type ComputerToolResult,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpClient } from "effect/http";

import { requireSettingsSecret } from "../../secrets/settingsSecretValue.ts";
import * as Settings from "../../serverSettings.ts";
import * as InstaBox from "./InstaBox.ts";
import * as LinuxDesktop from "./linuxDesktop.ts";

/**
 * PutmanCode's cloud computer: an InstaBox Linux desktop with a browser, used through the same
 * screenshot and act tools as the Mac. The machine is made on first use, woken when InstaBox has
 * paused it, and pauses itself after the configured idle minutes, so it costs only while used.
 */
export class CloudComputer extends Context.Service<
  CloudComputer,
  {
    readonly screenshot: Effect.Effect<ComputerToolResult, ComputerToolError>;
    /** Runs the steps in order in one call, then takes one screenshot. */
    readonly act: (
      steps: ReadonlyArray<ComputerAction>,
    ) => Effect.Effect<ComputerToolResult, ComputerToolError>;
  }
>()("t3/computer/cloud/CloudComputer") {}

const TEMPLATE = "agent-browser";
const SPEC = { vcpus: 2, memMiB: 4096 } as const;
const READY_TIMEOUT_MS = 180_000;
const DESKTOP_INSTALL_TIMEOUT_MS = 180_000;
const POLL_INTERVAL = "2 seconds";
// A machine seen ready this recently is used without asking InstaBox again.
const READY_TRUST_MS = 60_000;
const WATCH_LINK_SECONDS = 3600;
const WATCH_LINK_REUSE_MARGIN_MS = 5 * 60_000;
const EXEC_TIMEOUT_SECONDS = 60;

const isInstaBoxError = Schema.is(InstaBox.InstaBoxError);

const NOT_CONFIGURED =
  "The cloud computer is not set up. Ask the user to add an InstaBox API key in Settings → Devices → Cloud computer.";

const failed = (reason: string, cause?: unknown) =>
  new ComputerToolError({ code: "failed", reason, ...(cause === undefined ? {} : { cause }) });

const fromInstaBox = (error: InstaBox.InstaBoxError) => {
  if (error.status === 401 || error.status === 403) {
    return new ComputerToolError({
      code: "not_configured",
      reason: `InstaBox refused the cloud computer's API key (${error.code}). Ask the user to check it in Settings → Integrations → Cloud computer.`,
      cause: error,
    });
  }
  if (
    error.retryable ||
    error.code === "no_capacity" ||
    error.code === "quota_exceeded" ||
    error.code === "rate_limited"
  ) {
    return new ComputerToolError({
      code: "unavailable",
      reason: `The cloud computer is unavailable right now: ${error.message} Try again in a minute.`,
      cause: error,
    });
  }
  return failed(`The cloud computer failed: ${error.message}`, error);
};

const make = Effect.gen(function* () {
  const settings = yield* Settings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const lock = yield* Semaphore.make(1);
  let ready: { readonly apiKey: string; readonly machine: string; readonly at: number } | null =
    null;
  let watch: { readonly machine: string; readonly url: string; readonly expiresAt: number } | null =
    null;
  // The desktop's size in the last screenshot, so actions are checked against what the agent saw.
  let screen: LinuxDesktop.ScreenSize = LinuxDesktop.CLOUD_SCREEN;

  const config = Effect.gen(function* () {
    const cloud: CloudComputerSettings = yield* settings.getSettings.pipe(
      Effect.map((current) => current.cloudComputer),
      Effect.mapError((cause) => failed("Could not read the cloud computer's settings.", cause)),
    );
    const apiKey = yield* requireSettingsSecret(secrets, cloud.instaboxApiKey).pipe(
      Effect.mapError(
        (cause) => new ComputerToolError({ code: "not_configured", reason: cause.message, cause }),
      ),
    );
    if (apiKey.trim() === "") {
      return yield* new ComputerToolError({ code: "not_configured", reason: NOT_CONFIGURED });
    }
    const client = yield* InstaBox.makeClient(apiKey.trim()).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    return { cloud, apiKey: apiKey.trim(), client };
  });

  type Config = Effect.Success<typeof config>;

  const waitFor = Effect.fn("CloudComputer.waitFor")(function* (
    client: InstaBox.InstaBoxClient,
    operation: InstaBox.Operation,
  ) {
    let current = operation;
    while (current.state !== "succeeded" && current.state !== "failed") {
      current = yield* client.operation(current.id);
    }
    if (current.state === "failed") {
      return yield* new ComputerToolError({
        code: "unavailable",
        reason: "InstaBox could not start the cloud computer. Try again in a minute.",
        cause: current.error,
      });
    }
    return current;
  });

  const untilReady = Effect.fn("CloudComputer.untilReady")(function* (
    client: InstaBox.InstaBoxClient,
    machine: string,
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + READY_TIMEOUT_MS;
    while (true) {
      const found = yield* client.getMachine(machine);
      if (Option.isNone(found)) return yield* failed("The cloud computer's machine disappeared.");
      const current = found.value;
      if (current.state === "running" && current.runtime?.ready === true) return current;
      if (
        current.state === "error" ||
        current.state === "deleting" ||
        current.state === "deleted"
      ) {
        return yield* new ComputerToolError({
          code: "unavailable",
          reason: `The cloud computer's machine is ${current.state}. Check it in the InstaBox dashboard.`,
        });
      }
      if (current.state === "suspended" || current.state === "stopped") {
        yield* waitFor(client, yield* client.startMachine(machine));
      } else {
        if ((yield* Clock.currentTimeMillis) > deadline) {
          return yield* new ComputerToolError({
            code: "unavailable",
            reason: "The cloud computer did not start within 3 minutes. Try again shortly.",
          });
        }
        yield* Effect.sleep(POLL_INTERVAL);
      }
    }
  });

  const ensureDesktop = Effect.fn("CloudComputer.ensureDesktop")(function* (
    client: InstaBox.InstaBoxClient,
    machine: string,
  ) {
    let desktop = yield* client.desktop(machine, { action: "status" });
    if (!desktop.installed) {
      if (!desktop.installing) yield* client.desktop(machine, { action: "install" });
      const deadline = (yield* Clock.currentTimeMillis) + DESKTOP_INSTALL_TIMEOUT_MS;
      while (!desktop.installed) {
        if (desktop.failed === true || (yield* Clock.currentTimeMillis) > deadline) {
          return yield* failed("The cloud computer's desktop could not be installed.");
        }
        yield* Effect.sleep(POLL_INTERVAL);
        desktop = yield* client.desktop(machine, { action: "status" });
      }
    }
    if (!desktop.running) {
      yield* client.desktop(machine, {
        action: "start",
        width: LinuxDesktop.CLOUD_SCREEN.width,
        height: LinuxDesktop.CLOUD_SCREEN.height,
      });
    }
  });

  /** The machine's id once it runs with its desktop up, making or waking it as needed. */
  const ensureReady = Effect.fn("CloudComputer.ensureReady")(function* ({
    cloud,
    apiKey,
    client,
  }: Config) {
    const now = yield* Clock.currentTimeMillis;
    if (ready !== null && ready.apiKey === apiKey && now - ready.at < READY_TRUST_MS) {
      return ready.machine;
    }
    const idleSeconds = cloud.idleMinutes * 60;
    const existing = yield* client.getMachine(cloud.machineName);
    const machine = Option.isSome(existing)
      ? existing.value.id
      : ((yield* waitFor(
          client,
          yield* client.createMachine({
            name: cloud.machineName,
            templateId: TEMPLATE,
            ...SPEC,
            autoSuspendAfterSeconds: idleSeconds,
            metadata: { createdBy: "putmancode" },
          }),
        )).machineId ?? cloud.machineName);
    const running = yield* untilReady(client, machine);
    if (
      running.autoSuspendAfterSeconds !== undefined &&
      running.autoSuspendAfterSeconds !== idleSeconds
    ) {
      yield* client
        .updateMachine(machine, { autoSuspendAfterSeconds: idleSeconds })
        .pipe(Effect.ignore);
    }
    yield* ensureDesktop(client, machine);
    ready = { apiKey, machine, at: yield* Clock.currentTimeMillis };
    return machine;
  });

  const watchUrl = Effect.fn("CloudComputer.watchUrl")(function* (
    client: InstaBox.InstaBoxClient,
    machine: string,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (
      watch !== null &&
      watch.machine === machine &&
      watch.expiresAt - now > WATCH_LINK_REUSE_MARGIN_MS
    ) {
      return Option.some(watch.url);
    }
    // Only the machine's owner may make links; a workspace key gets 403 and the result has none.
    const link = yield* client.watchLink(machine, WATCH_LINK_SECONDS).pipe(Effect.option);
    if (Option.isNone(link)) return Option.none<string>();
    watch = {
      machine,
      url: link.value.url,
      expiresAt: Option.match(DateTime.make(link.value.expiresAt), {
        onNone: () => now + WATCH_LINK_SECONDS * 1000,
        onSome: DateTime.toEpochMillis,
      }),
    };
    return Option.some(link.value.url);
  });

  const run = Effect.fn("CloudComputer.run")(function* (
    command: LinuxDesktop.DesktopCommand,
    steps: ReadonlyArray<ComputerAction> = [],
  ) {
    const current = yield* config;
    const exec = (machine: string) =>
      current.client.exec(machine, { ...command, timeoutSeconds: EXEC_TIMEOUT_SECONDS });
    let machine = yield* ensureReady(current);
    const output = yield* exec(machine).pipe(
      Effect.catchIf(
        // Paused since it was last seen ready: wake it and try once more.
        (error) => error.code === "machine_not_running",
        () =>
          Effect.gen(function* () {
            ready = null;
            machine = yield* ensureReady(current);
            return yield* exec(machine);
          }),
      ),
    );
    if (output.timedOut || output.truncated) {
      return yield* failed(
        "The cloud computer returned an incomplete result. Take a screenshot before retrying any actions.",
      );
    }
    if (output.exitCode !== 0) {
      return yield* failed(
        `The cloud computer could not do that (exit ${output.exitCode}): ${output.stderr.trim().slice(0, 500) || "no details"}`,
      );
    }
    const report = LinuxDesktop.parseDesktopReport(output.stdout, steps);
    if (Result.isFailure(report)) return yield* failed(report.failure);
    const link = yield* watchUrl(current.client, machine);
    const size = report.success.size ?? LinuxDesktop.CLOUD_SCREEN;
    screen = size;
    return {
      screenshot: {
        mimeType: "image/jpeg" as const,
        data: report.success.jpegBase64,
        width: size.width,
        height: size.height,
      },
      ...(report.success.done === undefined ? {} : { done: report.success.done }),
      ...(report.success.note === undefined ? {} : { note: report.success.note }),
      ...(report.success.window === undefined ? {} : { window: report.success.window }),
      ...(Option.isSome(link) ? { watchUrl: link.value } : {}),
    } satisfies ComputerToolResult;
  });

  const guarded = <A>(effect: Effect.Effect<A, ComputerToolError | InstaBox.InstaBoxError>) =>
    lock
      .withPermit(effect)
      .pipe(Effect.mapError((error) => (isInstaBoxError(error) ? fromInstaBox(error) : error)));

  const screenshot = guarded(run(LinuxDesktop.screenshotCommand)).pipe(
    Effect.withSpan("CloudComputer.screenshot"),
  );

  const act = Effect.fn("CloudComputer.act")(function* (steps: ReadonlyArray<ComputerAction>) {
    const command = LinuxDesktop.desktopStepsCommand(steps, screen);
    if (Result.isFailure(command)) {
      return yield* new ComputerToolError({ code: "invalid_action", reason: command.failure });
    }
    return yield* guarded(run(command.success, steps));
  });

  return CloudComputer.of({ screenshot, act });
});

export const layer = Layer.effect(CloudComputer, make);
