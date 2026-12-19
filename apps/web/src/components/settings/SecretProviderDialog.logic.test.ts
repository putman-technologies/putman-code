import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import {
  classifySecretProvider,
  draftFromSecretProvider,
  emptySecretProviderDraft,
  secretProviderFromDraft,
} from "./SecretProviderDialog.logic";

describe("secretProviderFromDraft", () => {
  it("adds a provider keyed by its name and reports every field that blocks it", () => {
    expect(
      secretProviderFromDraft(
        { ...emptySecretProviderDraft, name: "  1Password!  ", account: "my.1password.com" },
        new Set(),
        {
          mode: "add",
        },
      ),
    ).toEqual(
      Result.succeed({
        id: "1password",
        config: {
          kind: "one_password",
          label: "1Password!",
          config: { account: "my.1password.com" },
        },
      }),
    );

    const blocked = secretProviderFromDraft(
      { ...emptySecretProviderDraft, name: "1Password", account: "--help" },
      new Set(["1password"]),
      { mode: "add" },
    );
    expect(Result.isFailure(blocked) && Object.keys(blocked.failure).toSorted()).toEqual([
      "account",
      "name",
    ]);
  });

  it("signs in as a service account with a new or the stored token", () => {
    const token = `ops_${"a".repeat(40)}`;
    expect(
      secretProviderFromDraft(
        { ...emptySecretProviderDraft, name: "Server", signIn: "service_account", token },
        new Set(),
        { mode: "add" },
      ),
    ).toEqual(
      Result.succeed({
        id: "server",
        config: { kind: "one_password", label: "Server", config: { serviceAccountToken: token } },
      }),
    );

    // Saved, the token comes back redacted; an empty field sends that back so the server keeps it.
    const saved = {
      kind: "one_password",
      label: "Server",
      config: { serviceAccountToken: "\u2022\u2022\u2022\u2022\u2022\u2022" },
    } as const;
    expect(classifySecretProvider(saved as never)).toMatchObject({ signIn: "service_account" });
    const draft = draftFromSecretProvider(saved as never);
    expect(draft).toMatchObject({ signIn: "service_account", token: "" });
    expect(
      secretProviderFromDraft(draft, new Set(["server"]), { mode: "edit", id: "server" as never }),
    ).toEqual(Result.succeed({ id: "server", config: saved }));
  });

  it("asks for a token that looks like one", () => {
    for (const token of ["", "not-a-token", "ops_ with space"]) {
      const result = secretProviderFromDraft(
        { ...emptySecretProviderDraft, name: "Server", signIn: "service_account", token },
        new Set(),
        { mode: "add" },
      );
      expect(Result.isFailure(result) && Object.keys(result.failure), token).toEqual(["token"]);
    }
  });
});
