// Finds, reads and saves 1Password items through `op`, for agents' password tools. Values never
// pass through a command line: they are read from `op`'s output and written through an
// owner-only template file, so no process list or shell history ever holds one.
import { isCommandMissingCause } from "@t3tools/provider-core/server/snapshotProbe";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  isServiceAccountConfig,
  type OnePasswordSecretProviderConfig,
} from "../shared/definition.ts";
import { runOnePassword } from "./cli.ts";

export class OnePasswordItemError extends Schema.TaggedError<OnePasswordItemError>()(
  "OnePasswordItemError",
  {
    reason: Schema.Literals([
      "cli_missing",
      "locked",
      "not_found",
      "ambiguous",
      "no_field",
      "vault_required",
      "invalid_request",
      "failed",
    ]),
    detail: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const fail = (reason: OnePasswordItemError["reason"], detail: string, cause?: unknown) =>
  Effect.fail(
    new OnePasswordItemError({ reason, detail, ...(cause === undefined ? {} : { cause }) }),
  );

// `op` errors look like `[ERROR] 2026/12/19 18:00:00 message`; agents get the message alone.
const opMessage = (stderr: string) =>
  stderr
    .split("\n")
    .map((line) =>
      line
        .replace(/^\[ERROR\]\s*/, "")
        .replace(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}\s*/, "")
        .trim(),
    )
    .filter((line) => line.length > 0)
    .join(" ")
    .slice(0, 500);

const LOCKED =
  /not signed in|session expired|authorization (?:timeout|prompt dismissed)|account is not signed in|unlock|biometric|no accounts configured|invalid service account token|signin credentials are not compatible/i;
const MISSING = /isn't an item|isn't a vault|no item found|not found|isn't in any vault/i;
const BAD_TOKEN =
  /DecodeSACredentials|illegal base64|invalid service account token|signin credentials are not compatible|unauthorized/i;

const run = Effect.fn("OnePasswordItems.run")(function* (
  config: OnePasswordSecretProviderConfig,
  command: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
) {
  const result = yield* runOnePassword(config, command, args).pipe(
    Effect.catch((error) =>
      isCommandMissingCause(error)
        ? fail(
            "cli_missing",
            "The 1Password CLI (`op`) is not installed on this machine, or not on PutmanCode's PATH.",
            error,
          )
        : fail("failed", "Could not run the 1Password CLI.", error),
    ),
  );
  if (result.code === 0) return result.stdout;
  const message = opMessage(result.stderr) || `op exited with code ${result.code}.`;
  if (isServiceAccountConfig(config) && BAD_TOKEN.test(message)) {
    return yield* fail(
      "locked",
      `1Password did not accept the service account token (${message}). It may be mistyped or revoked: paste a new one in Settings → Secrets.`,
    );
  }
  if (LOCKED.test(message)) {
    return yield* fail(
      "locked",
      isServiceAccountConfig(config)
        ? `1Password refused the service account: ${message}`
        : `1Password is locked or did not approve PutmanCode: ${message} Unlock the 1Password app (turn on Settings → Developer → Integrate with 1Password CLI), then try again.`,
    );
  }
  return yield* fail(MISSING.test(message) ? "not_found" : "failed", message);
});

/** Decodes `op`'s JSON output, failing with what it was meant to be. */
const jsonDecoder =
  <A>(decode: (text: string) => Option.Option<A>, what: string) =>
  (text: string) =>
    Option.match(decode(text), {
      onNone: () => fail("failed", `1Password returned ${what} PutmanCode could not read.`),
      onSome: (value) => Effect.succeed(value),
    });

const Vault = Schema.Struct({ id: Schema.String, name: Schema.String });
export type OnePasswordVault = typeof Vault.Type;

const ListedItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  category: Schema.String,
  vault: Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) }),
  additional_information: Schema.optionalKey(Schema.String),
  urls: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ href: Schema.String, primary: Schema.optionalKey(Schema.Boolean) }),
    ),
  ),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  updated_at: Schema.optionalKey(Schema.String),
});
type ListedItem = typeof ListedItem.Type;

const ItemField = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  label: Schema.optionalKey(Schema.String),
  purpose: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.String),
  totp: Schema.optionalKey(Schema.String),
  reference: Schema.optionalKey(Schema.String),
  section: Schema.optionalKey(
    Schema.Struct({ id: Schema.String, label: Schema.optionalKey(Schema.String) }),
  ),
});
type ItemField = typeof ItemField.Type;

const FullItem = Schema.Struct({
  ...ListedItem.fields,
  fields: Schema.optionalKey(Schema.Array(ItemField)),
});

const decodeVaults = jsonDecoder(
  Schema.decodeOption(Schema.fromJsonString(Schema.Array(Vault))),
  "a vault list",
);
const decodeItemList = jsonDecoder(
  Schema.decodeOption(Schema.fromJsonString(Schema.Array(ListedItem))),
  "an item list",
);
const decodeItem = (what: string) =>
  jsonDecoder(Schema.decodeOption(Schema.fromJsonString(FullItem)), what);
const encodeTemplate = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));

/** What an agent may know about an item without any of its values. */
export interface OnePasswordItemSummary {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly vault: OnePasswordVault;
  /** The username for a login, or what 1Password lists under the title for other kinds. */
  readonly detail?: string;
  readonly urls: ReadonlyArray<string>;
}

export interface OnePasswordFieldSummary {
  readonly id: string;
  readonly label: string;
  readonly type: string;
  readonly section?: string;
  readonly reference?: string;
}

const vaultNames = (vaults: ReadonlyArray<OnePasswordVault>) =>
  new Map(vaults.map((vault) => [vault.id, vault.name]));

const summarize = (
  item: ListedItem,
  names: ReadonlyMap<string, string>,
): OnePasswordItemSummary => {
  const detail = item.additional_information?.trim();
  return {
    id: item.id,
    title: item.title,
    category: item.category,
    vault: {
      id: item.vault.id,
      name: item.vault.name ?? names.get(item.vault.id) ?? item.vault.id,
    },
    ...(detail ? { detail } : {}),
    urls: (item.urls ?? []).map((url) => url.href).slice(0, 3),
  };
};

const listVaults = Effect.fn("OnePasswordItems.listVaults")(function* (
  config: OnePasswordSecretProviderConfig,
) {
  const stdout = yield* run(config, ["vault", "list"], ["--format=json"]);
  return yield* decodeVaults(stdout);
});

const findVault = (vaults: ReadonlyArray<OnePasswordVault>, wanted: string) => {
  const lower = wanted.trim().toLowerCase();
  return (
    vaults.find((vault) => vault.id === wanted.trim()) ??
    vaults.find((vault) => vault.name.toLowerCase() === lower)
  );
};

const resolveVault = Effect.fn("OnePasswordItems.resolveVault")(function* (
  vaults: ReadonlyArray<OnePasswordVault>,
  wanted: string,
) {
  const vault = findVault(vaults, wanted);
  if (vault !== undefined) return vault;
  return yield* fail(
    "not_found",
    `No vault named "${wanted}". Vaults you can use: ${vaults.map((v) => v.name).join(", ") || "none"}.`,
  );
});

const listItems = Effect.fn("OnePasswordItems.listItems")(function* (
  config: OnePasswordSecretProviderConfig,
  vaults: ReadonlyArray<OnePasswordVault>,
  only: OnePasswordVault | undefined,
) {
  const list = (vault: OnePasswordVault | undefined) =>
    run(
      config,
      ["item", "list"],
      ["--format=json", ...(vault ? [`--vault=${vault.id}`] : [])],
    ).pipe(Effect.flatMap(decodeItemList));
  // A service account must name a vault for every item command; an app sign-in lists them all.
  if (only !== undefined || !isServiceAccountConfig(config)) return yield* list(only);
  const perVault = yield* Effect.forEach(vaults, list, { concurrency: 3 });
  return perVault.flat();
});

const hostOf = (href: string) => {
  try {
    return new URL(href.includes("://") ? href : `https://${href}`).hostname.toLowerCase();
  } catch {
    return href.toLowerCase();
  }
};

/** Higher is closer. Every word of the query has to appear somewhere in the item. */
const matchScore = (item: ListedItem, query: string): number => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  const title = item.title.toLowerCase();
  const hosts = (item.urls ?? []).map((url) => hostOf(url.href));
  const haystack = [
    title,
    item.additional_information ?? "",
    item.vault.name ?? "",
    item.category,
    ...(item.urls ?? []).map((url) => url.href),
    ...(item.tags ?? []),
  ]
    .join("\n")
    .toLowerCase();
  if (!words.every((word) => haystack.includes(word))) return 0;
  const whole = words.join(" ");
  let score = 1;
  if (title === whole) score += 100;
  else if (title.startsWith(whole)) score += 50;
  else if (title.includes(whole)) score += 25;
  if (hosts.some((host) => host === whole || host.endsWith(`.${whole}`))) score += 40;
  else if (hosts.some((host) => host.includes(whole))) score += 15;
  return score;
};

export const searchItems = Effect.fn("OnePasswordItems.search")(function* (
  config: OnePasswordSecretProviderConfig,
  input: { readonly query?: string; readonly vault?: string; readonly limit: number },
) {
  const vaults = yield* listVaults(config);
  const only = input.vault === undefined ? undefined : yield* resolveVault(vaults, input.vault);
  const items = yield* listItems(config, vaults, only);
  const names = vaultNames(vaults);
  const query = input.query?.trim() ?? "";
  const ranked = items
    .map((item) => ({ item, score: matchScore(item, query) }))
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (query === "" ? (b.item.updated_at ?? "").localeCompare(a.item.updated_at ?? "") : 0) ||
        a.item.title.localeCompare(b.item.title),
    );
  return {
    items: ranked.slice(0, input.limit).map(({ item }) => summarize(item, names)),
    total: ranked.length,
    vaults,
  };
});

/** The one item `item` names: an id, or a title that only one item has. */
const findItem = Effect.fn("OnePasswordItems.findItem")(function* (
  config: OnePasswordSecretProviderConfig,
  input: { readonly item: string; readonly vault?: string },
) {
  const vaults = yield* listVaults(config);
  const only = input.vault === undefined ? undefined : yield* resolveVault(vaults, input.vault);
  const items = yield* listItems(config, vaults, only);
  const wanted = input.item.trim();
  const byId = items.find((item) => item.id === wanted);
  if (byId !== undefined) return { listed: byId, vaults };
  const lower = wanted.toLowerCase();
  const byTitle = items.filter((item) => item.title.toLowerCase() === lower);
  const names = vaultNames(vaults);
  if (byTitle.length === 1) return { listed: byTitle[0]!, vaults };
  if (byTitle.length > 1) {
    return yield* fail(
      "ambiguous",
      `${byTitle.length} items are called "${wanted}": ${byTitle
        .map((item) => `${item.id} in ${item.vault.name ?? names.get(item.vault.id)}`)
        .join(", ")}. Pass the id.`,
    );
  }
  const suggestions = items
    .map((item) => ({ item, score: matchScore(item, wanted) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ item }) => `"${item.title}" (${item.id})`);
  return yield* fail(
    "not_found",
    `No item called "${wanted}"${only ? ` in ${only.name}` : ""}.${
      suggestions.length > 0 ? ` Close matches: ${suggestions.join(", ")}.` : ""
    }${
      isServiceAccountConfig(config)
        ? " A service account sees only the vaults it was given, never Personal or Private."
        : ""
    }`,
  );
});

const getFullItem = Effect.fn("OnePasswordItems.getFullItem")(function* (
  config: OnePasswordSecretProviderConfig,
  listed: ListedItem,
) {
  const stdout = yield* run(
    config,
    ["item", "get"],
    [listed.id, `--vault=${listed.vault.id}`, "--format=json"],
  );
  return yield* decodeItem("an item")(stdout);
});

const fieldLabel = (field: ItemField) => field.label?.trim() || field.id;

const summarizeField = (field: ItemField): OnePasswordFieldSummary => ({
  id: field.id,
  label: fieldLabel(field),
  type: field.type,
  ...(field.section?.label ? { section: field.section.label } : {}),
  ...(field.reference ? { reference: field.reference } : {}),
});

/** A field that can hold something worth reading: not empty notes or a blank template slot. */
const isReadable = (field: ItemField) =>
  (field.value !== undefined && field.value !== "") || field.totp !== undefined;

/** The field asked for, or the item's password, credential, or first hidden field. */
const pickField = (fields: ReadonlyArray<ItemField>, wanted: string | undefined) => {
  if (wanted !== undefined) {
    const lower = wanted.trim().toLowerCase();
    return (
      fields.find((field) => field.id.toLowerCase() === lower) ??
      fields.find((field) => fieldLabel(field).toLowerCase() === lower) ??
      (/^(?:otp|totp|one[- ]time(?: password| code)?|2fa|mfa)$/.test(lower)
        ? fields.find((field) => field.type === "OTP")
        : undefined)
    );
  }
  return (
    fields.find((field) => field.purpose === "PASSWORD" && isReadable(field)) ??
    fields.find((field) => field.id === "credential" && isReadable(field)) ??
    fields.find((field) => field.type === "CONCEALED" && isReadable(field))
  );
};

export interface OnePasswordReadResult {
  readonly item: OnePasswordItemSummary;
  readonly field: OnePasswordFieldSummary;
  /** Every field of the item, without values, so an agent can ask for another. */
  readonly fields: ReadonlyArray<OnePasswordFieldSummary>;
  readonly value: string;
}

export const readItemField = Effect.fn("OnePasswordItems.readField")(function* (
  config: OnePasswordSecretProviderConfig,
  input: { readonly item: string; readonly vault?: string; readonly field?: string },
) {
  const { listed, vaults } = yield* findItem(config, input);
  const full = yield* getFullItem(config, listed);
  const fields = full.fields ?? [];
  const summaries = fields.filter((field) => field.purpose !== "NOTES" || isReadable(field));
  const field = pickField(fields, input.field);
  const listedFields = summaries.map(fieldLabel).join(", ") || "none";
  if (field === undefined) {
    return yield* fail(
      "no_field",
      input.field === undefined
        ? `"${full.title}" has no password or hidden field. Pass \`field\`; its fields are: ${listedFields}.`
        : `"${full.title}" has no field "${input.field}". Its fields are: ${listedFields}.`,
    );
  }
  const value = field.type === "OTP" ? field.totp : field.value;
  if (value === undefined || value === "") {
    return yield* fail("no_field", `The "${fieldLabel(field)}" field of "${full.title}" is empty.`);
  }
  return {
    item: summarize(full, vaultNames(vaults)),
    field: summarizeField(field),
    fields: summaries.map(summarizeField),
    value,
  } satisfies OnePasswordReadResult;
});

export type OnePasswordSaveCategory = "login" | "password" | "api_credential";

const CATEGORY_TEMPLATE: Readonly<
  Record<OnePasswordSaveCategory, { readonly category: string; readonly secretField: string }>
> = {
  login: { category: "LOGIN", secretField: "password" },
  password: { category: "PASSWORD", secretField: "password" },
  api_credential: { category: "API_CREDENTIAL", secretField: "credential" },
};

export interface OnePasswordSaveInput {
  /** An existing item to change; otherwise a new item is created. */
  readonly item?: string;
  readonly vault?: string;
  readonly title?: string;
  readonly category: OnePasswordSaveCategory;
  readonly username?: string;
  readonly url?: string;
  readonly notes?: string;
  /** The secret to store. Without it and without `generate`, the existing secret stays. */
  readonly secret?: string;
  readonly generate?: { readonly length: number; readonly symbols: boolean };
}

const recipe = (generate: NonNullable<OnePasswordSaveInput["generate"]>) =>
  `--generate-password=letters,digits${generate.symbols ? ",symbols" : ""},${generate.length}`;

/** Writes `item` as JSON to an owner-only file only `op` reads, removed when the scope closes. */
const writeTemplate = Effect.fn("OnePasswordItems.writeTemplate")(function* (item: unknown) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* fileSystem.makeTempFileScoped({ prefix: "t3code-op-item-" });
  yield* fileSystem.chmod(path, 0o600);
  const json = encodeTemplate(item);
  if (Option.isNone(json)) return yield* Effect.die("A 1Password template is plain JSON.");
  yield* fileSystem.writeFileString(path, json.value, { mode: 0o600 });
  return path;
});

const templateFailed = Effect.mapError(
  (cause: unknown) =>
    new OnePasswordItemError({
      reason: "failed",
      detail: "Could not write the 1Password template.",
      cause,
    }),
);

const writableVault = Effect.fn("OnePasswordItems.writableVault")(function* (
  config: OnePasswordSecretProviderConfig,
  wanted: string | undefined,
) {
  const vaults = yield* listVaults(config);
  if (wanted !== undefined) return { vault: yield* resolveVault(vaults, wanted), vaults };
  // An app sign-in saves to the account's own vault when none is named; a service account has none.
  if (!isServiceAccountConfig(config)) return { vault: undefined, vaults };
  if (vaults.length === 1) return { vault: vaults[0], vaults };
  return yield* fail(
    "vault_required",
    `Pass \`vault\`: this service account can use ${vaults.map((v) => v.name).join(", ") || "no vaults"}.`,
  );
});

const createItem = Effect.fn("OnePasswordItems.create")(function* (
  config: OnePasswordSecretProviderConfig,
  input: OnePasswordSaveInput & { readonly title: string },
) {
  const { vault, vaults } = yield* writableVault(config, input.vault);
  const template = CATEGORY_TEMPLATE[input.category];
  const fields: Array<Record<string, string>> = [];
  if (input.username !== undefined) {
    fields.push({
      id: "username",
      type: "STRING",
      ...(input.category === "login" ? { purpose: "USERNAME" } : {}),
      label: "username",
      value: input.username,
    });
  }
  if (input.secret !== undefined) {
    fields.push({
      id: template.secretField,
      type: "CONCEALED",
      ...(template.secretField === "password" ? { purpose: "PASSWORD" } : {}),
      label: template.secretField,
      value: input.secret,
    });
  }
  if (input.notes !== undefined) {
    fields.push({
      id: "notesPlain",
      type: "STRING",
      purpose: "NOTES",
      label: "notesPlain",
      value: input.notes,
    });
  }
  const path = yield* writeTemplate({
    title: input.title,
    category: template.category,
    fields,
  }).pipe(templateFailed);
  const stdout = yield* run(
    config,
    ["item", "create"],
    [
      `--template=${path}`,
      "--format=json",
      ...(vault === undefined ? [] : [`--vault=${vault.id}`]),
      ...(input.url === undefined ? [] : [`--url=${input.url}`]),
      ...(input.generate === undefined ? [] : [recipe(input.generate)]),
    ],
  );
  return { created: yield* decodeItem("the new item")(stdout), vaults };
}, Effect.scoped);

/** The item's secret: its password, its API credential, or its first hidden field. */
const secretFieldOf = (fields: ReadonlyArray<ItemField>) =>
  fields.find((field) => field.purpose === "PASSWORD") ??
  fields.find((field) => field.id === "credential") ??
  fields.find((field) => field.type === "CONCEALED");

/** `op` assignment names escape `\`, `.` and `=` with a backslash. */
const escapeName = (name: string) => name.replace(/[\\.=]/g, (character) => `\\${character}`);

/** `[<section>.]<field>=<value>` for an existing field, so `op` changes only that field. */
const assignment = (field: ItemField, value: string) =>
  `${field.section?.label ? `${escapeName(field.section.label)}.` : ""}${escapeName(fieldLabel(field))}=${value}`;

/**
 * Changes only the fields asked for, with `op item edit` flags and assignment statements.
 * A JSON template would replace the whole item: 1Password drops passkeys from templates, so a
 * notes change could delete a login's passkey, and it would write back fields another writer
 * changed meanwhile. The cost is that a new secret value is an `op` argument while it runs.
 */
const editItem = Effect.fn("OnePasswordItems.edit")(function* (
  config: OnePasswordSecretProviderConfig,
  input: OnePasswordSaveInput & { readonly item: string },
) {
  const { listed, vaults } = yield* findItem(config, input);
  const args = [listed.id, `--vault=${listed.vault.id}`, "--format=json"];
  if (input.title !== undefined) args.push(`--title=${input.title}`);
  if (input.url !== undefined) args.push(`--url=${input.url}`);
  if (input.generate !== undefined) args.push(recipe(input.generate));
  const assignments: Array<string> = [];
  if (input.secret !== undefined || input.username !== undefined || input.notes !== undefined) {
    const fields = (yield* getFullItem(config, listed)).fields ?? [];
    const set = (existing: ItemField | undefined, created: string, value: string) =>
      assignments.push(
        existing === undefined ? `${created}=${value}` : assignment(existing, value),
      );
    if (input.username !== undefined) {
      set(
        fields.find((field) => field.purpose === "USERNAME" || field.id === "username"),
        "username[text]",
        input.username,
      );
    }
    if (input.secret !== undefined) {
      set(secretFieldOf(fields), "password[password]", input.secret);
    }
    if (input.notes !== undefined) {
      set(
        fields.find((field) => field.purpose === "NOTES"),
        "notesPlain",
        input.notes,
      );
    }
  }
  if (args.length === 3 && assignments.length === 0) {
    return yield* fail(
      "invalid_request",
      "Nothing to change: pass a new secret, `generate`, or a field.",
    );
  }
  const stdout = yield* run(config, ["item", "edit"], [...args, ...assignments]);
  return { created: yield* decodeItem("the changed item")(stdout), vaults };
});

export interface OnePasswordSaveResult {
  readonly item: OnePasswordItemSummary;
  readonly created: boolean;
  /** Where the secret now lives, to use as a secret reference in settings. */
  readonly reference?: string;
}

export const saveItem = Effect.fn("OnePasswordItems.save")(function* (
  config: OnePasswordSecretProviderConfig,
  input: OnePasswordSaveInput,
) {
  if (input.secret !== undefined && input.generate !== undefined) {
    return yield* fail("invalid_request", "Pass a secret or `generate`, not both.");
  }
  if (input.generate !== undefined && input.category === "api_credential") {
    return yield* fail(
      "invalid_request",
      "1Password generates passwords only for logins and passwords.",
    );
  }
  const isNew = input.item === undefined;
  if (isNew && (input.title === undefined || input.title.trim() === "")) {
    return yield* fail("invalid_request", "A new item needs a `title`.");
  }
  const { created, vaults } = isNew
    ? yield* createItem(config, { ...input, title: input.title! })
    : yield* editItem(config, { ...input, item: input.item! });
  const field = secretFieldOf(created.fields ?? []);
  return {
    item: summarize(created, vaultNames(vaults)),
    created: isNew,
    ...(field?.reference ? { reference: field.reference } : {}),
  } satisfies OnePasswordSaveResult;
});
