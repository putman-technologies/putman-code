// This machine's 1Password, for agents' password tools: the 1Password secret provider configured
// in Settings → Secrets, signed in through the app or as a service account.
import {
  PasswordToolError,
  type PasswordGetResult,
  type PasswordSaveCategory,
  type PasswordSaveResult,
  type PasswordSearchResult,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  isServiceAccountConfig,
  OnePasswordSecretProviderConfig,
} from "@t3tools/secret-provider-onepassword/shared/definition";
import * as OnePasswordItems from "@t3tools/secret-provider-onepassword/server/items";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { ChildProcessSpawner } from "effect/process";

import * as Settings from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";

const PASSWORD_SEARCH_DEFAULT_LIMIT = 10;
const GENERATE_DEFAULT_LENGTH = 32;
const SECRET_FILE_MAX_BYTES = 10_000;

/** A field read for an agent: its value, which the caller delivers, and what the item holds. */
export type PasswordReadResult = Pick<
  PasswordGetResult,
  "item" | "field" | "fields" | "provider"
> & {
  readonly value: string;
};

export interface PasswordSaveRequest {
  readonly provider?: string | undefined;
  readonly item?: string | undefined;
  readonly vault?: string | undefined;
  readonly title?: string | undefined;
  readonly category?: PasswordSaveCategory | undefined;
  readonly username?: string | undefined;
  readonly url?: string | undefined;
  readonly notes?: string | undefined;
  readonly secret?: string | undefined;
  readonly generate?:
    | { readonly length?: number | undefined; readonly symbols?: boolean | undefined }
    | undefined;
}

export class PasswordVault extends Context.Service<
  PasswordVault,
  {
    readonly search: (input: {
      readonly provider?: string | undefined;
      readonly query?: string | undefined;
      readonly vault?: string | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<PasswordSearchResult, PasswordToolError>;
    /** The field's value comes back for the caller to deliver; it is never logged here. */
    readonly read: (input: {
      readonly provider?: string | undefined;
      readonly item: string;
      readonly vault?: string | undefined;
      readonly field?: string | undefined;
    }) => Effect.Effect<PasswordReadResult, PasswordToolError>;
    readonly save: (
      input: PasswordSaveRequest,
    ) => Effect.Effect<PasswordSaveResult, PasswordToolError>;
    /** A secret an agent left in a file, such as one `password_get` wrote, without its final newline. */
    readonly readSecretFile: (path: string) => Effect.Effect<string, PasswordToolError>;
  }
>()("t3/passwords/PasswordVault") {}

const decodeConfig = Schema.decodeUnknownOption(OnePasswordSecretProviderConfig);

const notConfigured = (reason: string) => new PasswordToolError({ code: "not_configured", reason });

/** The 1Password provider to use: the one named, or the only one this machine has. */
const pickOnePassword = (
  providers: ServerSettings["secretProviders"],
  wanted: string | undefined,
): Effect.Effect<
  { readonly id: string; readonly config: OnePasswordSecretProviderConfig },
  PasswordToolError
> => {
  const candidates = Object.entries(providers).flatMap(([id, entry]) => {
    if (entry.kind !== "one_password") return [];
    const config = decodeConfig(entry.config);
    // A token still redacted was never stored here, such as a settings file copied by hand.
    const usable =
      Option.isSome(config) &&
      !(
        isServiceAccountConfig(config.value) && config.value.serviceAccountToken === SECRET_REDACTED
      );
    return [{ id, label: entry.label, config: usable ? config.value : undefined }];
  });
  const usable = candidates.flatMap(({ id, label, config }) =>
    config === undefined ? [] : [{ id, label, config }],
  );
  if (candidates.length === 0) {
    return Effect.fail(
      notConfigured(
        "1Password is not set up on this machine. Ask the user to add it in Settings → Secrets: the 1Password app on a Mac, or a service account token on a server.",
      ),
    );
  }
  const listed = usable.map((p) => `${p.label} (${p.id})`).join(", ") || "none usable";
  if (wanted !== undefined) {
    // An exact id names that provider and no other. Otherwise agents pass the name shown in
    // Settings as often as the id, in any case. A match that is not usable fails rather than
    // falling through to another provider.
    const fold = (text: string) => text.trim().toLowerCase();
    const exact = candidates.filter((candidate) => candidate.id === wanted);
    const matches =
      exact.length > 0
        ? exact
        : candidates.filter(
            (candidate) =>
              fold(candidate.id) === fold(wanted) || fold(candidate.label) === fold(wanted),
          );
    const [match] = matches;
    if (matches.length === 1 && match !== undefined) {
      return match.config === undefined
        ? Effect.fail(
            notConfigured(
              `The 1Password provider "${match.label}" (${match.id}) is not usable on this machine; ask the user to fix it in Settings → Secrets.`,
            ),
          )
        : Effect.succeed({ id: match.id, config: match.config });
    }
    return Effect.fail(
      notConfigured(
        matches.length === 0
          ? `No 1Password provider "${wanted}" here. Providers: ${listed}.`
          : `Several 1Password providers are called "${wanted}"; pass the id: ${listed}.`,
      ),
    );
  }
  if (usable.length === 0) {
    return Effect.fail(
      notConfigured(
        "1Password is set up on this machine but not usable; ask the user to fix it in Settings → Secrets.",
      ),
    );
  }
  if (usable.length > 1) {
    return Effect.fail(
      notConfigured(
        `This machine has ${usable.length} 1Password providers; pass \`provider\`: ${listed}.`,
      ),
    );
  }
  return Effect.succeed(usable[0]!);
};

const toToolError = (error: OnePasswordItems.OnePasswordItemError) =>
  new PasswordToolError({ code: error.reason, reason: error.detail, cause: error });

const make = Effect.gen(function* () {
  const serverSettings = yield* Settings.ServerSettingsService;
  const services = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >();

  const configFor = (provider: string | undefined) =>
    serverSettings.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new PasswordToolError({
            code: "failed",
            reason: "Could not read this machine's settings.",
            cause,
          }),
      ),
      Effect.flatMap((settings) => pickOnePassword(settings.secretProviders, provider)),
    );

  const withItems = <A>(
    provider: string | undefined,
    use: (
      config: OnePasswordSecretProviderConfig,
    ) => Effect.Effect<
      A,
      OnePasswordItems.OnePasswordItemError,
      ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
    >,
  ) =>
    configFor(provider).pipe(
      Effect.flatMap(({ id, config }) =>
        use(config).pipe(
          // The id, so a follow-up call reaches this provider even if its name changes.
          Effect.map((result) => ({ ...result, provider: id })),
          Effect.mapError(toToolError),
          Effect.provideContext(services),
        ),
      ),
    );

  const search: PasswordVault["Service"]["search"] = (input) =>
    withItems(input.provider, (config) =>
      OnePasswordItems.searchItems(config, {
        ...(input.query === undefined ? {} : { query: input.query }),
        ...(input.vault === undefined ? {} : { vault: input.vault }),
        limit: input.limit ?? PASSWORD_SEARCH_DEFAULT_LIMIT,
      }).pipe(
        Effect.map((found): PasswordSearchResult => ({
          items: found.items,
          total: found.total,
          vaults: found.vaults,
          signIn: isServiceAccountConfig(config) ? "service_account" : "app",
        })),
      ),
    ).pipe(Effect.withSpan("PasswordVault.search"));

  const read: PasswordVault["Service"]["read"] = (input) =>
    withItems(input.provider, (config) =>
      OnePasswordItems.readItemField(config, {
        item: input.item,
        ...(input.vault === undefined ? {} : { vault: input.vault }),
        ...(input.field === undefined ? {} : { field: input.field }),
      }),
    ).pipe(Effect.withSpan("PasswordVault.read"));

  const save: PasswordVault["Service"]["save"] = (input) =>
    withItems(input.provider, (config) =>
      OnePasswordItems.saveItem(config, {
        ...(input.item === undefined ? {} : { item: input.item }),
        ...(input.vault === undefined ? {} : { vault: input.vault }),
        ...(input.title === undefined ? {} : { title: input.title }),
        category: input.category ?? "login",
        ...(input.username === undefined ? {} : { username: input.username }),
        ...(input.url === undefined ? {} : { url: input.url }),
        ...(input.notes === undefined ? {} : { notes: input.notes }),
        ...(input.secret === undefined ? {} : { secret: input.secret }),
        ...(input.generate === undefined
          ? {}
          : {
              generate: {
                length: input.generate.length ?? GENERATE_DEFAULT_LENGTH,
                symbols: input.generate.symbols ?? true,
              },
            }),
      }),
    ).pipe(Effect.withSpan("PasswordVault.save"));

  const readSecretFile: PasswordVault["Service"]["readSecretFile"] = Effect.fn(
    "PasswordVault.readSecretFile",
  )(function* (file) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const invalid = (reason: string) => new PasswordToolError({ code: "invalid_request", reason });
    if (!path.isAbsolute(file)) return yield* invalid("`file` must be an absolute path.");
    const info = yield* fileSystem
      .stat(file)
      .pipe(Effect.mapError(() => invalid(`Could not read ${file}.`)));
    if (info.type !== "File") return yield* invalid(`${file} is not a file.`);
    if (info.size > SECRET_FILE_MAX_BYTES) {
      return yield* invalid(`${file} is larger than a secret (${SECRET_FILE_MAX_BYTES} bytes).`);
    }
    const text = yield* fileSystem
      .readFileString(file)
      .pipe(Effect.mapError(() => invalid(`Could not read ${file}.`)));
    const value = text.replace(/\r?\n$/, "");
    if (value.trim() === "") return yield* invalid(`${file} is empty.`);
    return value;
  }, Effect.provideContext(services));

  return PasswordVault.of({ search, read, save, readSecretFile });
});

export const layer = Layer.effect(PasswordVault, make);
