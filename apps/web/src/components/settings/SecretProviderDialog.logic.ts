import {
  SecretProviderId,
  SecretProviderKind,
  SecretProviderLabel,
  type SecretProviderConfig,
} from "@t3tools/contracts";
import {
  OnePasswordAccount,
  OnePasswordSecretProviderConfig,
  OnePasswordServiceAccountToken,
} from "@t3tools/secret-provider-onepassword/shared/definition";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

const decodeSecretProviderId = Schema.decodeOption(SecretProviderId);
const decodeOnePasswordConfig = Schema.decodeUnknownOption(OnePasswordSecretProviderConfig);

export type ClassifiedSecretProvider =
  | { readonly kind: "one_password"; readonly signIn: "app"; readonly account: OnePasswordAccount }
  | {
      readonly kind: "one_password";
      readonly signIn: "service_account";
      /** Arrives redacted; sent back as is, it keeps the token the server stores. */
      readonly storedToken: OnePasswordServiceAccountToken;
    }
  | { readonly kind: "unsupported" };

/** Unknown kinds and configs that no longer decode are shown read-only; removal stays available. */
export function classifySecretProvider(provider: SecretProviderConfig): ClassifiedSecretProvider {
  if (provider.kind !== "one_password") return { kind: "unsupported" };
  const decoded = decodeOnePasswordConfig(provider.config);
  if (decoded._tag === "None") return { kind: "unsupported" };
  return "account" in decoded.value
    ? { kind: "one_password", signIn: "app", account: decoded.value.account }
    : {
        kind: "one_password",
        signIn: "service_account",
        storedToken: decoded.value.serviceAccountToken,
      };
}

/** Stable and readable in settings.json, so re-adding a provider under the same name restores its variables. */
function secretProviderIdFromName(name: string): SecretProviderId | null {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64)
    .replace(/-$/, "");
  return Option.getOrNull(decodeSecretProviderId(slug));
}

/** Names with no Latin letter or digit (Cyrillic, CJK) have no slug, so they take the first free generic id. */
function fallbackSecretProviderId(existingIds: ReadonlySet<string>): SecretProviderId {
  for (let n = 1; ; n += 1) {
    const id = SecretProviderId.make(n === 1 ? "one-password" : `one-password-${n}`);
    if (!existingIds.has(id)) return id;
  }
}

export type OnePasswordSignIn = "app" | "service_account";

export interface SecretProviderDraft {
  readonly name: string;
  readonly signIn: OnePasswordSignIn;
  readonly account: string;
  /** A new token; empty keeps `storedToken`. */
  readonly token: string;
  readonly storedToken?: string;
}

export const emptySecretProviderDraft: SecretProviderDraft = {
  name: "",
  signIn: "app",
  account: "",
  token: "",
};

export function draftFromSecretProvider(provider: SecretProviderConfig): SecretProviderDraft {
  const classified = classifySecretProvider(provider);
  if (classified.kind !== "one_password")
    return { ...emptySecretProviderDraft, name: provider.label };
  return classified.signIn === "app"
    ? { ...emptySecretProviderDraft, name: provider.label, account: classified.account }
    : {
        ...emptySecretProviderDraft,
        name: provider.label,
        signIn: "service_account",
        storedToken: classified.storedToken,
      };
}

export type SecretProviderTarget =
  | { readonly mode: "add" }
  | { readonly mode: "edit"; readonly id: SecretProviderId };

export type SecretProviderDraftIssues = {
  readonly [Field in "name" | "account" | "token"]?: string;
};

function decodeField<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: string,
  emptyMessage: string,
): Result.Result<S["Type"], string> {
  const trimmed = value.trim();
  if (trimmed.length === 0) return Result.fail(emptyMessage);
  return Result.mapError(Schema.decodeResult(schema)(trimmed), (error) => error.message);
}

/** The settings entry a draft adds or replaces, or every field that blocks it, one message each. */
export function secretProviderFromDraft(
  draft: SecretProviderDraft,
  existingIds: ReadonlySet<string>,
  target: SecretProviderTarget,
  resolve: MessageResolver = m,
): Result.Result<
  { readonly id: SecretProviderId; readonly config: SecretProviderConfig },
  SecretProviderDraftIssues
> {
  const label = decodeField(SecretProviderLabel, draft.name, resolve(msg("Enter a name.")));
  const serviceAccount = draft.signIn === "service_account";
  const account: Result.Result<OnePasswordAccount | undefined, string> = serviceAccount
    ? Result.succeed(undefined)
    : decodeField(OnePasswordAccount, draft.account, resolve(msg("Enter the 1Password account.")));
  const token: Result.Result<OnePasswordServiceAccountToken | undefined, string> = !serviceAccount
    ? Result.succeed(undefined)
    : draft.token.trim() === "" && draft.storedToken !== undefined
      ? Result.succeed(OnePasswordServiceAccountToken.make(draft.storedToken))
      : Result.flatMap(
          decodeField(
            OnePasswordServiceAccountToken,
            draft.token,
            resolve(msg("Paste the service account token.")),
          ),
          (value) =>
            value.startsWith("ops_")
              ? Result.succeed(value)
              : Result.fail(resolve(msg("A service account token starts with ops_."))),
        );

  let id: SecretProviderId | null = null;
  let nameIssue: string | undefined;
  if (Result.isFailure(label)) {
    nameIssue = label.failure;
  } else if (target.mode === "edit") {
    id = target.id;
  } else {
    id = secretProviderIdFromName(label.success) ?? fallbackSecretProviderId(existingIds);
    if (existingIds.has(id)) nameIssue = resolve(msg("A secret provider with this name exists."));
  }

  if (
    id === null ||
    nameIssue !== undefined ||
    Result.isFailure(label) ||
    Result.isFailure(account) ||
    Result.isFailure(token)
  ) {
    return Result.fail({
      ...(nameIssue === undefined ? {} : { name: nameIssue }),
      ...(Result.isFailure(account) ? { account: account.failure } : {}),
      ...(Result.isFailure(token) ? { token: token.failure } : {}),
    });
  }
  const config: OnePasswordSecretProviderConfig =
    token.success !== undefined
      ? { serviceAccountToken: token.success }
      : { account: account.success! };
  return Result.succeed({
    id,
    config: {
      kind: SecretProviderKind.make("one_password"),
      label: label.success,
      config,
    },
  });
}
