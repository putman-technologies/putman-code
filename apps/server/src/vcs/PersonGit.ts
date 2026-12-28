import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** How a member's Git commands run: without the owner's credentials, with the member's own. */
export interface PersonGitPolicy {
  /** Applied over the server's environment; `undefined` unsets a variable. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Command-scope config, which wins over every config file. */
  readonly config: ReadonlyArray<readonly [key: string, value: string]>;
  /** Why a push must not start: the member has no credential of their own to push with. */
  readonly pushRefusal?: string | undefined;
}

/** Set around a member's Git work; resolved per command, so env file edits apply at once. */
export const PersonGit = Context.Reference<Effect.Effect<PersonGitPolicy> | null>(
  "t3/vcs/PersonGit",
  { defaultValue: () => null },
);
