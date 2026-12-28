import { expect, it } from "@effect/vitest";
import { PersonId } from "@t3tools/contracts";
import { PersonForgeCredential } from "@t3tools/source-control-core/server/PersonForgeCredential";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { ActingMember, actingAs, forgeWrite } from "./ActingMember.ts";

const joelene: ActingMember = {
  personId: PersonId.make("person:joelene"),
  gitHubToken: (host) =>
    Effect.succeed(host === "github.com" ? Option.some(Redacted.make("member")) : Option.none()),
};

const write = forgeWrite((detail) => detail);
const seen = Effect.all({
  person: PersonForgeCredential,
  scope: SourceControlRateLimit.CredentialScope,
});

it.effect("runs a member's forge writes on their own token and credential scope", () =>
  Effect.gen(function* () {
    const owner = yield* seen.pipe(write("github", "github.com"));
    const member = yield* seen.pipe(write("github", "github.com"), actingAs(joelene));
    const elsewhere = yield* seen.pipe(
      write("github", "git.acme.internal"),
      actingAs(joelene),
      Effect.flip,
    );

    expect(owner).toEqual({ person: null, scope: "" });
    expect(member.person).not.toBeNull();
    // Batched GitHub requests share a credential, so a member's never join the owner's batch.
    expect(member.scope).toBe("person:person:joelene");
    expect(elsewhere).toContain("need your own GitHub token");
  }),
);
