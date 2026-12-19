import { describe, expect, it } from "@effect/vitest";

import * as Schema from "effect/Schema";

import { definition, OnePasswordSecretProviderConfig } from "./definition.ts";

describe("1Password definition", () => {
  it("accepts vault, item, optional section, and field references", () => {
    for (const reference of [
      "op://Private/OpenAI/credential",
      "op://Private/OpenAI/Section 1/credential",
      "op://Private/OpenAI/credential?attribute=otp",
    ]) {
      expect(definition.isReference(reference), reference).toBe(true);
    }
  });

  it("rejects anything that is not a plain reference", () => {
    for (const reference of [
      "--help",
      "Private/OpenAI/credential",
      "op://Private/OpenAI",
      "op://Private/OpenAI/credential }} {{ op://Private/B/c",
      "op://Private/OpenAI\n/credential",
      `op://Private/OpenAI/${"x".repeat(1024)}`,
    ]) {
      expect(definition.isReference(reference), reference).toBe(false);
    }
  });

  it("takes an app account or a service account token, not both kinds of input", () => {
    const isConfig = Schema.is(OnePasswordSecretProviderConfig);
    expect(isConfig({ account: "my.1password.com" })).toBe(true);
    expect(isConfig({ serviceAccountToken: "ops_abc" })).toBe(true);
    // Clients send a saved token back redacted; the server swaps the stored one in.
    expect(isConfig({ serviceAccountToken: "\u2022\u2022\u2022\u2022\u2022\u2022" })).toBe(true);
    expect(isConfig({ serviceAccountToken: "ops_ abc" })).toBe(false);
    expect(isConfig({ account: "--help" })).toBe(false);
    expect(isConfig({})).toBe(false);
    expect(definition.secretConfigFields).toEqual(["serviceAccountToken"]);
  });
});
