import { type EnvironmentId, HostPressureLevel } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

/** How long a linked machine's load is trusted before it is read again. */
const PEER_READING_TTL_MS = 30_000;
/** A machine that takes longer than this to say how loaded it is does not take the work. */
const PEER_READ_TIMEOUT = Duration.seconds(5);
/** Reading load is allowed at any mode, so the call carries the narrowest. */
const READ_LIMITS = { runtimeMode: "approval-required", interactionMode: "default" } as const;

const PeerReading = Schema.Struct({
  /** Absent from older servers. */
  machine: Schema.optionalKey(
    Schema.Struct({
      pressure: Schema.Struct({ memory: HostPressureLevel, cpu: HostPressureLevel }),
    }),
  ),
});

export interface OverflowTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

interface Levels {
  readonly memory: HostPressureLevel;
  readonly cpu: HostPressureLevel;
}

/** Agents slow down from `elevated`, so overflow starts there rather than waiting for `severe`. */
const isUnderPressure = (levels: Levels) => levels.memory !== "none" || levels.cpu !== "none";

/**
 * Whether work should start on the linked machine instead of here. A machine too old to report
 * its load is trusted, since the user chose it to take the work.
 */
export const shouldOverflow = (input: {
  readonly here: Levels;
  readonly there: Levels | undefined;
}) => isUnderPressure(input.here) && (input.there === undefined || !isUnderPressure(input.there));

/**
 * Where new background work goes while this machine is busy. Settings name one linked
 * environment (`overflowEnvironmentId`); while CPU or memory here is under pressure and that
 * machine's is not, work that can run anywhere starts there.
 */
export class OverflowRouting extends Context.Service<
  OverflowRouting,
  {
    /**
     * The linked environment to start new background work in now, or none to keep it here.
     * Never fails: anything it cannot read keeps the work here.
     */
    readonly pickTarget: Effect.Effect<Option.Option<OverflowTarget>>;
  }
>()("t3/peer/OverflowRouting") {}

/** What picking a target reads, as plain effects, so the choice can be tested on its own. */
export interface OverflowReads {
  /** `overflowEnvironmentId` from Settings. */
  readonly configured: Effect.Effect<EnvironmentId | null>;
  readonly here: Effect.Effect<Levels>;
  /** The stored link, or undefined when there is none. */
  readonly link: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<{ readonly label: string; readonly expiresAt: DateTime.Utc } | undefined>;
  /** The machine's load; none when it did not answer, undefined levels when it is too old to say. */
  readonly there: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<Option.Option<Levels | undefined>>;
}

/** Each read happens only when the ones before it leave overflow possible. */
export const pickTargetWith = Effect.fn("OverflowRouting.pickTarget")(function* (
  reads: OverflowReads,
) {
  const environmentId = yield* reads.configured;
  if (environmentId === null) return Option.none<OverflowTarget>();
  const here = yield* reads.here;
  if (!isUnderPressure(here)) return Option.none<OverflowTarget>();
  const link = yield* reads.link(environmentId);
  if (link === undefined || !DateTime.isGreaterThan(link.expiresAt, yield* DateTime.now)) {
    return Option.none<OverflowTarget>();
  }
  const there = yield* reads.there(environmentId);
  if (Option.isNone(there) || !shouldOverflow({ here, there: there.value })) {
    return Option.none<OverflowTarget>();
  }
  return Option.some({ environmentId, label: link.label });
});

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const hostResources = yield* HostResources.HostResources;
  const links = yield* PeerLinks.PeerLinks;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  // One reading per machine, so a burst of tasks asks it once.
  const readings = yield* Ref.make(
    new Map<EnvironmentId, { readonly at: number; readonly levels: Levels | undefined }>(),
  );

  const readPeer = Effect.fn("OverflowRouting.readPeer")(function* (environmentId: EnvironmentId) {
    const now = yield* Clock.currentTimeMillis;
    const cached = (yield* Ref.get(readings)).get(environmentId);
    if (cached !== undefined && now - cached.at < PEER_READING_TTL_MS) {
      return Option.some(cached.levels);
    }
    const read = yield* peers
      .call({
        environmentId,
        tool: "t3_environment_read",
        arguments: { environmentId },
        limits: READ_LIMITS,
        success: PeerReading,
      })
      .pipe(Effect.timeoutOption(PEER_READ_TIMEOUT), Effect.option, Effect.map(Option.flatten));
    if (Option.isNone(read)) return Option.none();
    const levels = read.value.machine?.pressure;
    yield* Ref.update(readings, (current) =>
      new Map(current).set(environmentId, { at: now, levels }),
    );
    return Option.some(levels);
  });

  const pickTarget = pickTargetWith({
    configured: settings.getSettings.pipe(
      Effect.map((current) => current.overflowEnvironmentId),
      Effect.orElseSucceed(() => null),
    ),
    here: hostResources.readPressure,
    link: (environmentId) =>
      links.get(environmentId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      ),
    there: readPeer,
  });

  return OverflowRouting.of({ pickTarget });
});

export const layer = Layer.effect(OverflowRouting, make);
