import { PersonId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as DraftTerminals from "./DraftTerminals.ts";

const SAM = PersonId.make("sam");

it.effect("forgets saved scrollback only when a member claims a draft first", () =>
  Effect.gen(function* () {
    const forgotten: Array<string> = [];
    const claim = (threadId: string, personId: PersonId | undefined) =>
      DraftTerminals.claimDraft(
        threadId,
        personId,
        Effect.sync(() => forgotten.push(threadId)),
      );

    // The owner's own drafts keep their scrollback.
    yield* claim("owner-draft", undefined);
    // After a restart nobody holds Sam's draft, so what was saved under it is not shown to them.
    yield* claim("sam-draft", SAM);
    yield* claim("sam-draft", SAM);
    // A draft someone else opened stays theirs.
    yield* claim("owner-draft", SAM);

    expect(forgotten).toEqual(["sam-draft"]);
    expect(yield* DraftTerminals.usableBy("owner-draft", SAM)).toBe(false);
    expect(yield* DraftTerminals.usableBy("sam-draft", SAM)).toBe(true);
  }).pipe(Effect.provideService(DraftTerminals.DraftTerminals, DraftTerminals.make())),
);
