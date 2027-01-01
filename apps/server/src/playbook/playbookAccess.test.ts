import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  DEFAULT_PLAYBOOK_CONFIG,
  type AuthSessionId,
  type PlaybookConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { playbookAccess, playbookHostKind, playbookPrincipal } from "./playbookAccess.ts";

const admin = {
  sessionId: "admin-session",
  scopes: [
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
    AuthSettingsWriteScope,
    AuthAccessWriteScope,
    AuthSourceControlWriteScope,
  ],
};
const member = {
  sessionId: "member-session",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};
const viewer = { sessionId: "viewer-session", scopes: [AuthOrchestrationReadScope] };
// Holds settings:write alone, which is not enough to manage the library.
const settingsOnly = {
  sessionId: "settings-session",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthSettingsWriteScope],
};

const configured = (patch: Partial<PlaybookConfig>): PlaybookConfig => ({
  ...DEFAULT_PLAYBOOK_CONFIG,
  repository: "example/playbook",
  ...patch,
});

describe("playbookAccess", () => {
  it("hides an unconfigured library from everyone but administrators", () => {
    expect(playbookAccess(member, DEFAULT_PLAYBOOK_CONFIG)).toBeNull();
    expect(playbookAccess(admin, DEFAULT_PLAYBOOK_CONFIG)).toEqual({
      admin: true,
      canRun: true,
      canRunDrafts: true,
      canPropose: true,
    });
  });

  it("keeps the default policy to administrators", () => {
    const config = configured({});
    expect(config.accessPolicy).toBe("admins");
    expect(playbookAccess(member, config)).toBeNull();
    expect(playbookAccess(settingsOnly, config)).toBeNull();
    expect(playbookAccess(admin, config)?.admin).toBe(true);
  });

  it("lets selected sessions in and keeps drafts to administrators unless allowed", () => {
    const config = configured({
      accessPolicy: "selected",
      allowedSessionIds: ["member-session" as AuthSessionId],
    });
    expect(playbookAccess(member, config)).toEqual({
      admin: false,
      canRun: true,
      canRunDrafts: false,
      canPropose: false,
    });
    expect(playbookAccess(viewer, config)).toBeNull();
    expect(playbookAccess(member, { ...config, allowDraftRuns: true })?.canRunDrafts).toBe(true);
  });

  it("gives read-only sessions the library without running", () => {
    expect(playbookAccess(viewer, configured({ accessPolicy: "everyone" }))).toEqual({
      admin: false,
      canRun: false,
      canRunDrafts: false,
      canPropose: false,
    });
    expect(
      playbookAccess({ sessionId: "none", scopes: [] }, configured({ accessPolicy: "everyone" })),
    ).toBeNull();
  });
});

describe("playbookPrincipal", () => {
  it("shares the owner's record across administrator devices and separates everyone else", () => {
    expect(playbookPrincipal(admin)).toBe("owner");
    expect(playbookPrincipal({ ...admin, sessionId: "admin-phone" })).toBe("owner");
    expect(playbookPrincipal(member)).toBe("session:member-session");
    expect(playbookPrincipal(settingsOnly)).toBe("session:settings-session");
  });
});

describe("playbookHostKind", () => {
  it.each([
    ["github.com", "github"],
    ["acme.ghe.com", "github"],
    ["git.example.com", "forgejo"],
    ["codeberg.org", "forgejo"],
    ["github.com.evil.com", null],
    ["api.github.com", null],
    ["a.b.ghe.com", null],
    ["localhost", null],
    ["10.0.0.1", null],
    ["169.254.169.254", null],
  ])("%s → %s", (host, kind) => {
    expect(playbookHostKind(host)).toBe(kind);
  });
});
