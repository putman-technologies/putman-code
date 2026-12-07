import { AuthGrantScope, AuthPersonalAssistantScope } from "@t3tools/contracts";
import { Flag } from "effect/cli";

export const authScopesFlag = (defaults: ReadonlyArray<AuthGrantScope>) =>
  Flag.Literals("scope", AuthGrantScope.literals).pipe(
    Flag.withDescription(
      `Authorization scope to grant. Repeat for multiple scopes; replaces the default set: ${defaults.join(", ")}.`,
    ),
    Flag.atLeast(0),
    Flag.map((scopes) => [...new Set(scopes.length > 0 ? scopes : defaults)]),
  );

export const withLydFlag = Flag.Boolean("with-lyd").pipe(
  Flag.withDescription("Allow this device to read and use the VPS owner's personal Lyd assistant."),
  Flag.withDefault(false),
);
export function pairingScopes(scopes: ReadonlyArray<AuthGrantScope>, withLyd: boolean) {
  return withLyd ? [...new Set([...scopes, AuthPersonalAssistantScope])] : scopes;
}
