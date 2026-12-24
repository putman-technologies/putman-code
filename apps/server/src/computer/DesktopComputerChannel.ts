/**
 * The desktop app's side of computer use, over two bootstrap fds: the server says what agents do
 * on the screen and which apps they ask for, and the desktop answers with Stop and the user's
 * answers. A server the desktop app didn't start (a VPS, `t3` in a terminal) has no channel.
 */
import * as NodeStream from "@effect/platform-node/NodeStream";
import {
  DesktopComputerCommand,
  DesktopComputerEvent,
  type DesktopComputerCommand as DesktopComputerCommandType,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Ndjson from "effect/encoding/Ndjson";
import * as NodeNet from "node:net";

import * as ServerConfig from "../config.ts";
import { writeAllToFileDescriptor } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const decodeEvent = Schema.decodeUnknownEffect(DesktopComputerEvent);
const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(DesktopComputerCommand));

export class DesktopComputerChannel extends Context.Service<
  DesktopComputerChannel,
  {
    readonly available: boolean;
    /** Never fails: a broken channel only loses the badge. */
    readonly send: (command: DesktopComputerCommandType) => Effect.Effect<void>;
    readonly events: Stream.Stream<DesktopComputerEvent>;
  }
>()("t3/computer/DesktopComputerChannel") {}

const unavailable = DesktopComputerChannel.of({
  available: false,
  send: Effect.fn("DesktopComputerChannel.sendNowhere")(function* (_command) {
    yield* Effect.void;
  }),
  events: Stream.empty,
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const inputFd = config.desktopComputerFd;
  const controlFd = config.desktopComputerControlFd;
  if (inputFd === undefined || controlFd === undefined) return unavailable;

  const writeLock = yield* Semaphore.make(1);
  const events = yield* PubSub.unbounded<DesktopComputerEvent>();

  const send = (command: DesktopComputerCommandType) =>
    writeLock.withPermits(1)(
      encodeCommand(command).pipe(
        Effect.flatMap((line) => writeAllToFileDescriptor(controlFd, Buffer.from(`${line}\n`))),
        Effect.catchCause((cause) =>
          Effect.logWarning("desktop computer command failed", { cause }),
        ),
      ),
    );

  // Socket reads can be cancelled; filesystem pipe reads keep Node alive after scope shutdown.
  const readable = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeNet.Socket({ fd: inputFd, readable: true, writable: false })),
    (stream) => Effect.sync(() => stream.destroy()),
  );
  yield* NodeStream.fromReadable<Uint8Array, Error>({
    evaluate: () => readable,
    closeOnDone: true,
    onError: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  }).pipe(
    Stream.pipeThroughChannel(Ndjson.decode({ ignoreEmptyLines: true })),
    Stream.mapEffect((value) => decodeEvent(value).pipe(Effect.option)),
    Stream.runForEach((decoded) =>
      Option.isNone(decoded) ? Effect.void : PubSub.publish(events, decoded.value),
    ),
    Effect.catchCause((cause) => Effect.logWarning("desktop computer channel stopped", { cause })),
    Effect.forkScoped,
  );

  return DesktopComputerChannel.of({
    available: true,
    send,
    events: Stream.fromPubSub(events),
  });
});

export const layer = Layer.effect(DesktopComputerChannel, make);
