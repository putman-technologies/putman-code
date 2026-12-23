import type {
  GetUserPoolMfaConfigResponse,
  SetUserPoolMfaConfigRequest,
} from "@distilled.cloud/aws/cognito-identity-provider";

/**
 * The SetUserPoolMfaConfig call that offers authenticator apps (TOTP) to every user, each choosing
 * whether to use one, and keeps the pool's other factors as they are. Null when the pool already
 * offers them. Alchemy's UserPool can set the MFA mode but has no TOTP switch, so
 * `scripts/enable-totp-mfa.ts` sends this once per pool, before the deploy that sets "OPTIONAL".
 */
export function totpMfaUpdate(
  userPoolId: string,
  current: GetUserPoolMfaConfigResponse,
): SetUserPoolMfaConfigRequest | null {
  const mode = current.MfaConfiguration ?? "OFF";
  if (current.SoftwareTokenMfaConfiguration?.Enabled === true && mode !== "OFF") return null;
  return {
    UserPoolId: userPoolId,
    // Never lower a pool that already requires MFA.
    MfaConfiguration: mode === "ON" ? "ON" : "OPTIONAL",
    SoftwareTokenMfaConfiguration: { Enabled: true },
    ...(current.SmsMfaConfiguration ? { SmsMfaConfiguration: current.SmsMfaConfiguration } : {}),
    ...(current.EmailMfaConfiguration
      ? { EmailMfaConfiguration: current.EmailMfaConfiguration }
      : {}),
    ...(current.WebAuthnConfiguration
      ? { WebAuthnConfiguration: current.WebAuthnConfiguration }
      : {}),
  };
}
