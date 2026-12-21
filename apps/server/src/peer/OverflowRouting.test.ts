import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as OverflowRouting from "./OverflowRouting.ts";

const SERVER1 = EnvironmentId.make("environment-server1");
const CALM = { memory: "none", cpu: "none" } as const;
const BUSY = { memory: "none", cpu: "elevated" } as const;
const SEVERE = { memory: "severe", cpu: "none" } as const;

interface Setup {
  readonly configured?: EnvironmentId | null;
  readonly here?: typeof CALM | typeof BUSY | typeof SEVERE;
  readonly link?: "linked" | "expired" | "missing";
  /** The linked machine's load, `"no answer"` when it does not answer, `"old"` when it cannot say. */
  readonly there?: typeof CALM | typeof BUSY | "no answer" | "old";
}

/** Picks with these reads, and lists which of them it made. */
const pick = (setup: Setup) =>
  Effect.gen(function* () {
    const read: Array<string> = [];
    const picked = yield* OverflowRouting.pickTargetWith({
      configured: Effect.sync(() => {
        read.push("settings");
        return setup.configured === undefined ? SERVER1 : setup.configured;
      }),
      here: Effect.sync(() => {
        read.push("here");
        return setup.here ?? BUSY;
      }),
      link: () =>
        Effect.sync(() => {
          read.push("link");
          return setup.link === "missing"
            ? undefined
            : {
                label: "server1",
                // The test clock starts at the epoch, so a link ending then has expired.
                expiresAt:
                  setup.link === "expired"
                    ? DateTime.makeUnsafe(0)
                    : DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
              };
        }),
      there: () =>
        Effect.sync(() => {
          read.push("there");
          const there = setup.there ?? CALM;
          return there === "no answer"
            ? Option.none()
            : Option.some(there === "old" ? undefined : there);
        }),
    });
    return { picked: Option.getOrUndefined(picked), read };
  });

describe("shouldOverflow", () => {
  it("overflows only while this machine is under pressure and the other is not", () => {
    expect(OverflowRouting.shouldOverflow({ here: BUSY, there: CALM })).toBe(true);
    expect(OverflowRouting.shouldOverflow({ here: SEVERE, there: CALM })).toBe(true);
    expect(OverflowRouting.shouldOverflow({ here: CALM, there: CALM })).toBe(false);
    expect(OverflowRouting.shouldOverflow({ here: BUSY, there: BUSY })).toBe(false);
    // A machine too old to report its load is trusted.
    expect(OverflowRouting.shouldOverflow({ here: BUSY, there: undefined })).toBe(true);
  });
});

describe("pickTargetWith", () => {
  it.effect("picks the linked machine while this one is busy and it is calm", () =>
    Effect.gen(function* () {
      const { picked } = yield* pick({});
      expect(picked).toEqual({ environmentId: SERVER1, label: "server1" });
    }),
  );

  it.effect("reads nothing more without a configured machine", () =>
    Effect.gen(function* () {
      expect(yield* pick({ configured: null })).toEqual({
        picked: undefined,
        read: ["settings"],
      });
    }),
  );

  it.effect("never asks the other machine while this one is calm", () =>
    Effect.gen(function* () {
      expect(yield* pick({ here: CALM })).toEqual({
        picked: undefined,
        read: ["settings", "here"],
      });
    }),
  );

  it.effect("keeps work here when the link is gone or expired", () =>
    Effect.gen(function* () {
      expect(yield* pick({ link: "missing" })).toEqual({
        picked: undefined,
        read: ["settings", "here", "link"],
      });
      expect((yield* pick({ link: "expired" })).picked).toBeUndefined();
    }),
  );

  it.effect("keeps work here when the other machine is busy too or does not answer", () =>
    Effect.gen(function* () {
      expect((yield* pick({ there: BUSY })).picked).toBeUndefined();
      expect((yield* pick({ there: "no answer" })).picked).toBeUndefined();
    }),
  );

  it.effect("trusts a machine too old to report its load", () =>
    Effect.gen(function* () {
      expect((yield* pick({ there: "old" })).picked?.environmentId).toBe(SERVER1);
    }),
  );
});
