import { PersonId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  hasOwnAgent,
  ownAgentInstance,
  personProviderInstances,
} from "./PersonProviderInstances.ts";

describe("personProviderInstances", () => {
  const joelene = PersonId.make("45af37bf-42f7-45cd-97dc-e0c0906df376");

  it("gives a new member their own Claude and ChatGPT", () => {
    expect(personProviderInstances(joelene, { providerInstances: {} })).toEqual([
      {
        operation: "create",
        instanceId: ProviderInstanceId.make("claude-45af37bf"),
        instance: { driver: ProviderDriverKind.make("claudeAgent"), personId: joelene },
      },
      {
        operation: "create",
        instanceId: ProviderInstanceId.make("codex-45af37bf"),
        instance: { driver: ProviderDriverKind.make("codex"), personId: joelene },
      },
    ]);
  });

  it("leaves an instance the owner already set up under that id", () => {
    const providerInstances = {
      [ProviderInstanceId.make("claude-45af37bf")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Joelene's Claude",
        personId: joelene,
      },
    };
    expect(
      personProviderInstances(joelene, { providerInstances }).map(({ instanceId }) => instanceId),
    ).toEqual([ProviderInstanceId.make("codex-45af37bf")]);
  });

  it("adds a member's own agent under the new-member id, or the next free one", () => {
    expect(ownAgentInstance(joelene, "codex", { providerInstances: {} })).toEqual({
      operation: "create",
      instanceId: ProviderInstanceId.make("codex-45af37bf"),
      instance: { driver: ProviderDriverKind.make("codex"), personId: joelene },
    });
    const providerInstances = {
      [ProviderInstanceId.make("claude-45af37bf")]: { driver: ProviderDriverKind.make("codex") },
      [ProviderInstanceId.make("claude-45af37bf-2")]: { driver: ProviderDriverKind.make("codex") },
    };
    expect(ownAgentInstance(joelene, "claudeAgent", { providerInstances }).instanceId).toBe(
      ProviderInstanceId.make("claude-45af37bf-3"),
    );
  });

  it("tells whether the member already has that agent", () => {
    const providerInstances = {
      [ProviderInstanceId.make("work")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        personId: joelene,
      },
      [ProviderInstanceId.make("codex")]: { driver: ProviderDriverKind.make("codex") },
    };
    expect(hasOwnAgent(joelene, "claudeAgent", { providerInstances })).toBe(true);
    // The owner's ChatGPT is not hers.
    expect(hasOwnAgent(joelene, "codex", { providerInstances })).toBe(false);
  });
});
