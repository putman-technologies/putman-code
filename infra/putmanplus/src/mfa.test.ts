import { describe, expect, it } from "vite-plus/test";

import { totpMfaUpdate } from "./mfa.ts";

describe("totpMfaUpdate", () => {
  it("offers authenticator apps on a pool with MFA off, leaving each user to opt in", () => {
    expect(totpMfaUpdate("us-east-1_pool", { MfaConfiguration: "OFF" })).toEqual({
      UserPoolId: "us-east-1_pool",
      MfaConfiguration: "OPTIONAL",
      SoftwareTokenMfaConfiguration: { Enabled: true },
    });
  });

  it("sends nothing once authenticator apps are on", () => {
    expect(
      totpMfaUpdate("us-east-1_pool", {
        MfaConfiguration: "OPTIONAL",
        SoftwareTokenMfaConfiguration: { Enabled: true },
      }),
    ).toBeNull();
  });

  it("keeps a required-MFA pool required, and keeps its other factors", () => {
    const sms = { SmsAuthenticationMessage: "Code: {####}" };
    expect(
      totpMfaUpdate("us-east-1_pool", { MfaConfiguration: "ON", SmsMfaConfiguration: sms }),
    ).toEqual({
      UserPoolId: "us-east-1_pool",
      MfaConfiguration: "ON",
      SoftwareTokenMfaConfiguration: { Enabled: true },
      SmsMfaConfiguration: sms,
    });
  });

  it("treats a pool with TOTP enabled but MFA off as still needing the switch", () => {
    expect(
      totpMfaUpdate("us-east-1_pool", {
        MfaConfiguration: "OFF",
        SoftwareTokenMfaConfiguration: { Enabled: true },
      })?.MfaConfiguration,
    ).toBe("OPTIONAL");
  });
});
