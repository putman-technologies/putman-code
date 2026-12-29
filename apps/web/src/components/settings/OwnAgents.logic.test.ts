import { PersonId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { ownAgentsOf } from "./OwnAgents.logic";

describe("ownAgentsOf", () => {
  const joelene = PersonId.make("45af37bf-42f7-45cd-97dc-e0c0906df376");

  it("finds the teammate's own agents and the one still missing", () => {
    const { own, missing } = ownAgentsOf(
      {
        "claude-45af37bf": { driver: ProviderDriverKind.make("claudeAgent"), personId: joelene },
        codex: { driver: ProviderDriverKind.make("codex") },
      },
      joelene,
    );
    expect([...own]).toEqual([["claudeAgent", ProviderInstanceId.make("claude-45af37bf")]]);
    expect(missing).toEqual(["codex"]);
  });

  it("finds none for the owner", () => {
    const { own, missing } = ownAgentsOf(
      { claudeAgent: { driver: ProviderDriverKind.make("claudeAgent") } },
      undefined,
    );
    expect(own.size).toBe(0);
    expect(missing).toEqual(["claudeAgent", "codex"]);
  });
});
