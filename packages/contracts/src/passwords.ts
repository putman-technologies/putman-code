import * as Schema from "effect/Schema";

import { SecretRef, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { clampedPositiveInt, OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";

const provider = Schema.optional(
  TrimmedNonEmptyString.check(Schema.isMaxLength(64)).annotate({
    description: "1Password provider name or id, if this machine has several.",
  }),
);

const ShortText = (max: number, description?: string) =>
  Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(max)).annotate(
      description === undefined ? {} : { description },
    ),
  );

export const PasswordVault = Schema.Struct({ id: Schema.String, name: Schema.String });
export type PasswordVault = typeof PasswordVault.Type;

export const PasswordItemSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  category: Schema.String,
  vault: PasswordVault,
  /** The username for a login, or what 1Password lists under the title for other kinds. */
  detail: Schema.optional(Schema.String),
  urls: Schema.Array(Schema.String),
});
export type PasswordItemSummary = typeof PasswordItemSummary.Type;

export const PasswordFieldSummary = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  type: Schema.String,
  section: Schema.optional(Schema.String),
  /** `op://` reference, usable as a 1Password secret reference in settings. */
  reference: Schema.optional(Schema.String),
});
export type PasswordFieldSummary = typeof PasswordFieldSummary.Type;

const PASSWORD_SEARCH_LIMIT_MAX = 50;

export const PasswordSearchInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  provider,
  query: ShortText(200, "Omit for recent items."),
  vault: ShortText(200, "Only this vault, by name or id."),
  limit: Schema.optional(
    clampedPositiveInt(PASSWORD_SEARCH_LIMIT_MAX).annotate({ description: "Default 10, most 50." }),
  ),
});
export type PasswordSearchInput = typeof PasswordSearchInput.Type;

export const PasswordSearchResult = Schema.Struct({
  items: Schema.Array(PasswordItemSummary),
  /** Matches in all, of which `items` holds the best. */
  total: Schema.Int,
  vaults: Schema.Array(PasswordVault),
  /** Which 1Password this machine signs in to: the app (all vaults) or a service account. */
  signIn: Schema.Literals(["app", "service_account"]),
  /** The provider id used; optional because older environments leave it out. */
  provider: Schema.optional(Schema.String),
});
export type PasswordSearchResult = typeof PasswordSearchResult.Type;

export const PasswordDelivery = Schema.Literals(["file", "secretRef", "reveal"]);
export type PasswordDelivery = typeof PasswordDelivery.Type;

export const PasswordGetInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  provider,
  item: TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
    description: "Id from password_search, or exact title.",
  }),
  vault: ShortText(200, "Vault name or id."),
  field: ShortText(200, "Label or id, e.g. username. Default: the password."),
  delivery: Schema.optional(
    PasswordDelivery.annotate({
      description:
        'file (default): owner-only file, use as `"$(cat <file>)"`. secretRef: one-use, for a T3 tool. reveal: the value, only if the user asked to see it.',
    }),
  ),
});
export type PasswordGetInput = typeof PasswordGetInput.Type;

export const PasswordGetResult = Schema.Struct({
  item: PasswordItemSummary,
  field: PasswordFieldSummary,
  fields: Schema.Array(PasswordFieldSummary),
  file: Schema.optional(Schema.String),
  secretRef: Schema.optional(SecretRef),
  /**
   * With `delivery: "reveal"`. A linked environment also sends it here for this environment to
   * deliver as asked; it is removed before any agent sees a file or ref result.
   */
  value: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
});
export type PasswordGetResult = typeof PasswordGetResult.Type;

export const PasswordSaveCategory = Schema.Literals(["login", "password", "api_credential"]);
export type PasswordSaveCategory = typeof PasswordSaveCategory.Type;

const PASSWORD_GENERATE_LENGTH_MIN = 8;
const PASSWORD_GENERATE_LENGTH_MAX = 64;

export const PasswordSaveInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  provider,
  item: ShortText(200, "Existing item to change; omit to create."),
  vault: ShortText(200, "Vault name or id."),
  title: ShortText(200, "Needed for a new item."),
  category: Schema.optional(
    PasswordSaveCategory.annotate({ description: "New items only. Default login." }),
  ),
  username: ShortText(500),
  url: ShortText(2000),
  notes: Schema.optional(Schema.String.check(Schema.isMaxLength(10_000))),
  generate: Schema.optional(
    Schema.Struct({
      length: Schema.optional(
        Schema.Int.check(
          Schema.isBetween({
            minimum: PASSWORD_GENERATE_LENGTH_MIN,
            maximum: PASSWORD_GENERATE_LENGTH_MAX,
          }),
        ).annotate({ description: "8 to 64. Default 32." }),
      ),
      symbols: Schema.optional(Schema.Boolean.annotate({ description: "Default true." })),
    }).annotate({
      description: "1Password makes it; nobody sees it.",
    }),
  ),
  secretRef: Schema.optional(
    SecretRef.annotate({ description: "From request_secret or password_get." }),
  ),
  file: ShortText(4096, "Absolute path of a file holding it."),
  value: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(10_000)).annotate({
      description: "Stays in the chat; prefer the others.",
    }),
  ),
});
export type PasswordSaveInput = typeof PasswordSaveInput.Type;

export const PasswordSaveResult = Schema.Struct({
  item: PasswordItemSummary,
  created: Schema.Boolean,
  /** `op://` reference to the stored secret, for a 1Password secret reference in settings. */
  reference: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
});
export type PasswordSaveResult = typeof PasswordSaveResult.Type;

export const PasswordToolErrorCode = Schema.Literals([
  "not_configured",
  "cli_missing",
  "locked",
  "not_found",
  "ambiguous",
  "no_field",
  "vault_required",
  "invalid_request",
  "failed",
]);
export type PasswordToolErrorCode = typeof PasswordToolErrorCode.Type;

export class PasswordToolError extends Schema.TaggedError<PasswordToolError>()(
  "PasswordToolError",
  {
    code: PasswordToolErrorCode,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}
