import { SecretProviderKind } from "@t3tools/contracts";
import { defineSecretProvider } from "@t3tools/secret-provider-core/shared/definition";
import * as Schema from "effect/Schema";

const ACCOUNT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Any value `op --account` accepts: shorthand, sign-in address, account ID, or user ID.
 * It is passed to the CLI as an argument, so it can never start with `-`.
 */
export const OnePasswordAccount = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.makeFilter((value: string) =>
    ACCOUNT_PATTERN.test(value)
      ? true
      : "1Password account must be a shorthand, sign-in address, or ID with no spaces.",
  ),
).pipe(Schema.brand("OnePasswordAccount"));
export type OnePasswordAccount = typeof OnePasswordAccount.Type;

/**
 * A 1Password service account token, for a machine with no 1Password app to unlock, such as a
 * server. It reaches `op` only through its environment, never as an argument. Clients only ever
 * see it redacted, so the redaction marker has to pass here too; `op` checks the token itself.
 */
export const OnePasswordServiceAccountToken = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8192),
  Schema.isPattern(/^\S+$/),
).pipe(Schema.brand("OnePasswordServiceAccountToken"));
export type OnePasswordServiceAccountToken = typeof OnePasswordServiceAccountToken.Type;

/** Signs in through the 1Password app on this machine, which can ask for Touch ID. */
export const OnePasswordAppConfig = Schema.Struct({
  account: OnePasswordAccount,
});
export type OnePasswordAppConfig = typeof OnePasswordAppConfig.Type;

/** Signs in as a service account, which sees only the vaults it was given. */
export const OnePasswordServiceAccountConfig = Schema.Struct({
  serviceAccountToken: OnePasswordServiceAccountToken,
});
export type OnePasswordServiceAccountConfig = typeof OnePasswordServiceAccountConfig.Type;

export const OnePasswordSecretProviderConfig = Schema.Union([
  OnePasswordAppConfig,
  OnePasswordServiceAccountConfig,
]);
export type OnePasswordSecretProviderConfig = typeof OnePasswordSecretProviderConfig.Type;

export const isServiceAccountConfig = (
  config: OnePasswordSecretProviderConfig,
): config is OnePasswordServiceAccountConfig => "serviceAccountToken" in config;

/** The config field the server keeps in its secret store and shows clients only redacted. */
const ONE_PASSWORD_SECRET_CONFIG_FIELDS = ["serviceAccountToken"] as const;

// 1Password secret reference syntax: names outside this charset must be written as item ids.
// It also keeps `{{`, `}}`, and line breaks out of the `op inject` template the server builds.
const NAME = String.raw`[A-Za-z0-9._-](?:[A-Za-z0-9 ._-]*[A-Za-z0-9._-])?`;
const REFERENCE = new RegExp(
  String.raw`^op://${NAME}(?:/${NAME}){2,3}(?:\?[a-z-]+=[A-Za-z0-9_-]+)?$`,
);
const MAX_REFERENCE_LENGTH = 1024;

export const definition = defineSecretProvider({
  kind: SecretProviderKind.make("one_password"),
  label: "1Password",
  configSchema: OnePasswordSecretProviderConfig,
  isReference: (reference) => reference.length <= MAX_REFERENCE_LENGTH && REFERENCE.test(reference),
  referencePlaceholder: "op://vault/item/field",
  invalidReferenceMessage: "Use a 1Password reference like op://vault/item/field.",
  secretConfigFields: ONE_PASSWORD_SECRET_CONFIG_FIELDS,
});
