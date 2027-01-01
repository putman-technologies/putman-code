import {
  ComputerToolError,
  ComputerToolResult,
  EnvironmentId,
  type ComputerAction,
  type OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ProcessRunner from "../processRunner.ts";

type VM = "linux" | "windows";
type Target = VM | "mac" | "auto";
type Failure = ComputerToolError | OrchestratorMcpFailure;
type Size = { readonly width: number; readonly height: number };
type Lease = { agent: string; until: number; size: Size };
const error = (code: ComputerToolError["code"], reason: string) =>
  new ComputerToolError({ code, reason });
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ screenshot: ComputerToolResult.fields.screenshot })),
);
const retry = "Take a new computer_screenshot before acting. Do not replay previous actions.";

const mayFallback = (failure: Failure) => {
  if (failure._tag === "ComputerToolError")
    return ["busy", "screen_locked", "unsupported_platform", "unavailable"].includes(failure.code);
  return (
    failure.code === "orchestration_error" &&
    (failure.message.startsWith("Another agent (") ||
      failure.message.startsWith("The Mac has recent keyboard or pointer activity.") ||
      failure.message.startsWith("The Mac's screen is locked") ||
      failure.message.includes("It may be offline or asleep, or its address may have changed") ||
      failure.message.includes("The call did not run there. Retry once in a moment"))
  );
};

export const makePool = (
  invoke: (
    vm: VM,
    steps: readonly ComputerAction[],
    size?: Size,
  ) => Effect.Effect<ComputerToolResult, ComputerToolError>,
  macId?: EnvironmentId,
) => {
  const locks = { linux: Semaphore.makeUnsafe(1), windows: Semaphore.makeUnsafe(1) };
  const macScreens = new Set<string>();
  const leases = new Map<VM, Lease>();
  const pinned = (agent: string) =>
    Array.from(leases.keys()).find((vm) => leases.get(vm)?.agent === agent);
  const release = (agent: string) => {
    macScreens.delete(agent);
    const vm = pinned(agent);
    if (vm) leases.delete(vm);
  };
  const desktop = Effect.fn("DesktopPool.desktop")(
    function* (agent: string, vm: VM, steps: readonly ComputerAction[]) {
      const now = yield* Clock.currentTimeMillis;
      const lease = leases.get(vm);
      if (lease && lease.agent !== agent && lease.until > now)
        return yield* error("busy", vm + " is in use by another chat.");
      if (steps.length && (lease?.agent !== agent || lease.until <= now))
        return yield* error("invalid_action", retry);
      if (steps.some((step) => step.ref !== undefined || step.replace === true))
        return yield* error(
          "invalid_action",
          "Use screenshot pixels on the VM. Element refs and replace are Mac-only.",
        );
      const result = yield* invoke(vm, steps, steps.length ? lease?.size : undefined).pipe(
        Effect.tapError(() => Effect.sync(() => release(agent))),
      );
      const { width, height } = result.screenshot;
      release(agent);
      leases.set(vm, {
        agent,
        size: { width, height },
        until: (yield* Clock.currentTimeMillis) + 120000,
      });
      return {
        ...result,
        computer: vm,
        ...(steps.length > 1 ? { done: steps.map((step, i) => `${i + 1}. ${step.action}`) } : {}),
      };
    },
    (effect, _agent, vm) => locks[vm].withPermit(effect),
  );
  const run = Effect.fn("DesktopPool.run")(function* (
    agent: string,
    target: Target | undefined,
    steps: readonly ComputerAction[],
    mac: Effect.Effect<ComputerToolResult, Failure>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const previous = pinned(agent);
    if (previous && !steps.length && now >= leases.get(previous)!.until) release(agent);
    const selected =
      target === undefined || target === "auto"
        ? target === "auto" && !steps.length
          ? undefined
          : pinned(agent)
        : target;
    if (selected === "linux" || selected === "windows")
      return yield* desktop(agent, selected, steps);
    if (steps.length) {
      if (target !== "mac" && !macScreens.has(agent)) return yield* error("invalid_action", retry);
      return yield* mac;
    }
    release(agent);
    const result = yield* mac.pipe(Effect.result);
    if (result._tag === "Success") {
      if (macScreens.size >= 128) macScreens.delete(macScreens.values().next().value!);
      macScreens.add(agent);
      return { ...result.success, computer: "mac" as const };
    }
    if (target === "mac" || !mayFallback(result.failure)) return yield* result.failure;
    const fallback = yield* desktop(agent, "linux", []).pipe(
      Effect.catchIf(
        (e) => e.code === "busy" || e.code === "unavailable",
        () => desktop(agent, "windows", []),
      ),
    );
    return {
      ...fallback,
      note:
        "Mac unavailable or busy. Using " +
        fallback.computer +
        ". Use computer: " +
        fallback.computer +
        " without environmentId.",
    };
  });
  return { run, macId, release };
};

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const dir = path.join(yield* HostProcess.HomeDirectory, ".config", "stoke", "computers");
  const command = path.join(dir, "console");
  if (!(yield* fs.exists(command).pipe(Effect.orElseSucceed(() => false)))) return undefined;
  const id = yield* fs.readFileString(path.join(dir, "mac")).pipe(Effect.option);
  const macId =
    Option.isSome(id) && id.value.trim() ? EnvironmentId.make(id.value.trim()) : undefined;
  return makePool(
    Effect.fn("DesktopPool.invoke")(function* (computer, steps, size) {
      const failure = error("unavailable", computer + " console unavailable. " + retry);
      const stdin = yield* encode({ computer, steps, ...size }).pipe(
        Effect.mapError(() => failure),
      );
      const output = yield* runner
        .run({
          command,
          args: [],
          stdin,
          timeout: "65 seconds",
          maxOutputBytes: 5000000,
        })
        .pipe(Effect.mapError(() => failure));
      if (output.code === 2 && steps.length)
        return yield* error(
          "invalid_action",
          "Check coordinates, US keyboard text and step parameters. " + retry,
        );
      if (output.code !== 0) return yield* failure;
      return yield* decode(output.stdout).pipe(Effect.mapError(() => failure));
    }),
    macId,
  );
});
