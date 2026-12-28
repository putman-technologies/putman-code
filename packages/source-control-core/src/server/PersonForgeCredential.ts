import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

/**
 * Set while one of the environment's members writes to a forge: their own token for a host, read
 * from their env file. A driver that honors it sends only this token, never the owner's sign-in,
 * and fails where the member has none; the server refuses a member's writes to drivers that do not.
 */
export const PersonForgeCredential = Context.Reference<{
  readonly token: (host: string) => Effect.Effect<Option.Option<Redacted.Redacted<string>>>;
} | null>("@t3tools/source-control-core/server/PersonForgeCredential", {
  defaultValue: () => null,
});
