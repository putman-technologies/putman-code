// oxlint-disable effecttsgo/global-date effecttsgo/extends-native-error -- Promise-based so web and mobile screens can await it outside an Effect runtime.
import { hkdf } from "@noble/hashes/hkdf";
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils";

/** Cognito's SRP group: RFC 5054's 3072-bit prime with generator 2. */
export const SRP_N = BigInt(
  "0x" +
    "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD" +
    "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED" +
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F" +
    "83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B" +
    "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510" +
    "15728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7" +
    "ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864D87602733EC86A64521F2B18177B200C" +
    "BBE117577A615D6C770988C0BAD946E208E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF",
);
const N = SRP_N;
const g = 2n;

export function modPow(base: bigint, exponent: bigint, modulus: bigint) {
  let result = 1n;
  let b = ((base % modulus) + modulus) % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

/** Cognito's hex encoding of a positive integer: even length, and a leading 00 when the top bit is set. */
export function padHex(value: bigint) {
  let hex = value.toString(16);
  if (hex.length % 2 === 1) hex = "0" + hex;
  else if ("89abcdef".includes(hex[0]!)) hex = "00" + hex;
  return hex;
}

const hashHex = (hex: string) => bytesToHex(sha256(hexToBytes(hex)));
const k = BigInt("0x" + hashHex(padHex(N) + padHex(g)));
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (value: number) => String(value).padStart(2, "0");

/** The exact `EEE MMM d HH:mm:ss UTC yyyy` form Cognito signs; the day is not zero-padded. */
export function srpTimestamp(date: Date) {
  return `${days[date.getUTCDay()]} ${months[date.getUTCMonth()]} ${date.getUTCDate()} ${two(
    date.getUTCHours(),
  )}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} UTC ${date.getUTCFullYear()}`;
}

const toBase64 = (bytes: Uint8Array) => globalThis.btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(globalThis.atob(text), (c) => c.charCodeAt(0));

/** Signs Cognito's PASSWORD_VERIFIER challenge. Pure so it can be tested with fixed inputs. */
export function passwordClaim(input: {
  poolName: string;
  userId: string;
  password: string;
  a: bigint;
  saltHex: string;
  serverBHex: string;
  secretBlock: string;
  timestamp: string;
}) {
  const A = modPow(g, input.a, N);
  const B = BigInt("0x" + input.serverBHex);
  if (B % N === 0n) throw new PutmanPlusAuthError("Unknown", "Invalid server SRP value.");
  const u = BigInt("0x" + hashHex(padHex(A) + padHex(B)));
  if (u === 0n) throw new PutmanPlusAuthError("Unknown", "Invalid SRP scrambler.");
  const identity = bytesToHex(
    sha256(utf8ToBytes(`${input.poolName}${input.userId}:${input.password}`)),
  );
  const x = BigInt("0x" + hashHex(padHex(BigInt("0x" + input.saltHex)) + identity));
  const S = modPow(B - k * modPow(g, x, N), input.a + u * x, N);
  const key = hkdf(sha256, hexToBytes(padHex(S)), hexToBytes(padHex(u)), "Caldera Derived Key", 16);
  const message = concatBytes(
    utf8ToBytes(input.poolName),
    utf8ToBytes(input.userId),
    fromBase64(input.secretBlock),
    utf8ToBytes(input.timestamp),
  );
  return toBase64(hmac(sha256, key, message));
}

export type PutmanPlusAuthErrorCode =
  | "NotAuthorized"
  | "UserNotConfirmed"
  | "UsernameExists"
  | "CodeMismatch"
  | "ExpiredCode"
  | "InvalidPassword"
  | "LimitExceeded"
  | "Network"
  /** The minutes Cognito allows between the password and the authenticator code ran out. */
  | "SessionExpired"
  /** The user pool doesn't offer authenticator apps yet, or this account hasn't set one up. */
  | "TwoStepUnavailable"
  | "Unknown";

export class PutmanPlusAuthError extends Error {
  readonly code: PutmanPlusAuthErrorCode;
  constructor(code: PutmanPlusAuthErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const errorCodes: Record<string, PutmanPlusAuthErrorCode> = {
  NotAuthorizedException: "NotAuthorized",
  UserNotFoundException: "NotAuthorized",
  UserNotConfirmedException: "UserNotConfirmed",
  UsernameExistsException: "UsernameExists",
  CodeMismatchException: "CodeMismatch",
  ExpiredCodeException: "ExpiredCode",
  InvalidPasswordException: "InvalidPassword",
  LimitExceededException: "LimitExceeded",
  TooManyRequestsException: "LimitExceeded",
  TooManyFailedAttemptsException: "LimitExceeded",
  CodeDeliveryFailureException: "Unknown",
  // VerifySoftwareToken's answer to a wrong code.
  EnableSoftwareTokenMFAException: "CodeMismatch",
  SoftwareTokenMFANotFoundException: "TwoStepUnavailable",
};

export interface PutmanPlusTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Epoch milliseconds, already shortened to leave room for clock skew. */
  readonly expiresAt: number;
}

/** The second step Cognito asks for after the password when the account has 2-step sign-in. */
export interface PutmanPlusTotpChallenge {
  readonly session: string;
  /** Cognito's internal user name, which the second step must repeat. */
  readonly username: string;
}

export type PutmanPlusSignInStep =
  | { readonly kind: "signedIn"; readonly tokens: PutmanPlusTokens }
  | { readonly kind: "totp"; readonly challenge: PutmanPlusTotpChallenge };

const ISSUER = "Stoke";

/**
 * The otpauth:// link authenticator apps read from a QR code. Cognito's codes are the defaults:
 * HMAC-SHA1, six digits, every 30 seconds.
 */
export function totpSetupUri(email: string, secret: string) {
  const label = `${encodeURIComponent(ISSUER)}:${encodeURIComponent(email.trim().toLowerCase())}`;
  const query = new URLSearchParams({
    secret,
    issuer: ISSUER,
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

/** Keeps the six digits from a pasted or spaced code. */
export const cleanTotpCode = (code: string) => code.replace(/\D/g, "");

interface Options {
  readonly region: string;
  readonly userPoolId: string;
  readonly clientId: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export function createPutmanPlusAuth(options: Options) {
  const http = options.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  const endpoint = `https://cognito-idp.${options.region}.amazonaws.com/`;
  const poolName = options.userPoolId.split("_")[1] ?? "";
  const clientId = options.clientId;

  async function call(operation: string, body: Record<string, unknown>) {
    let response: Response;
    try {
      response = await http(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-amz-json-1.1",
          "X-Amz-Target": `AWSCognitoIdentityProviderService.${operation}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new PutmanPlusAuthError(
        "Network",
        "Could not reach your Stoke account. Check your connection.",
      );
    }
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const type =
        String(data.__type ?? "")
          .split("#")
          .pop() ?? "";
      const message = String(data.message ?? type);
      // Cognito's answer when the pool doesn't offer authenticator apps (yet).
      if (type === "InvalidParameterException" && /mfa|software token/i.test(message))
        throw new PutmanPlusAuthError("TwoStepUnavailable", message);
      throw new PutmanPlusAuthError(errorCodes[type] ?? "Unknown", message);
    }
    return data;
  }

  function tokens(data: Record<string, unknown>, refreshToken?: string): PutmanPlusTokens {
    const result = data.AuthenticationResult as Record<string, unknown> | undefined;
    const accessToken = result?.AccessToken;
    const refresh = result?.RefreshToken ?? refreshToken;
    if (typeof accessToken !== "string" || typeof refresh !== "string")
      throw new PutmanPlusAuthError(
        "Unknown",
        "The Stoke account service returned an incomplete sign-in.",
      );
    const expiresIn = Number(result?.ExpiresIn ?? 3600);
    return { accessToken, refreshToken: refresh, expiresAt: now() + (expiresIn - 120) * 1000 };
  }

  const email = (value: string) => value.trim().toLowerCase();

  return {
    signUp: (address: string, password: string) =>
      call("SignUp", {
        ClientId: clientId,
        Username: email(address),
        Password: password,
        UserAttributes: [{ Name: "email", Value: email(address) }],
      }).then(() => undefined),
    confirmSignUp: (address: string, code: string) =>
      call("ConfirmSignUp", {
        ClientId: clientId,
        Username: email(address),
        ConfirmationCode: code.trim(),
      }).then(() => undefined),
    resendCode: (address: string) =>
      call("ResendConfirmationCode", { ClientId: clientId, Username: email(address) }).then(
        () => undefined,
      ),
    /**
     * Checks the password over SRP. Accounts with 2-step sign-in get a challenge to answer with
     * `answerTotp` instead of tokens.
     */
    async signIn(address: string, password: string): Promise<PutmanPlusSignInStep> {
      const a = BigInt("0x" + bytesToHex(randomBytes(128))) % N;
      const started = await call("InitiateAuth", {
        AuthFlow: "USER_SRP_AUTH",
        ClientId: clientId,
        AuthParameters: { USERNAME: email(address), SRP_A: modPow(g, a, N).toString(16) },
      });
      const challenge = started.ChallengeParameters as Record<string, string> | undefined;
      if (started.ChallengeName !== "PASSWORD_VERIFIER" || !challenge)
        throw new PutmanPlusAuthError(
          "Unknown",
          "The Stoke account service asked for an unsupported sign-in step.",
        );
      const timestamp = srpTimestamp(new Date(now()));
      const signature = passwordClaim({
        poolName,
        userId: challenge.USER_ID_FOR_SRP ?? "",
        password,
        a,
        saltHex: challenge.SALT ?? "",
        serverBHex: challenge.SRP_B ?? "",
        secretBlock: challenge.SECRET_BLOCK ?? "",
        timestamp,
      });
      const answered = await call("RespondToAuthChallenge", {
        ChallengeName: "PASSWORD_VERIFIER",
        ClientId: clientId,
        ChallengeResponses: {
          USERNAME: challenge.USER_ID_FOR_SRP,
          PASSWORD_CLAIM_SECRET_BLOCK: challenge.SECRET_BLOCK,
          PASSWORD_CLAIM_SIGNATURE: signature,
          TIMESTAMP: timestamp,
        },
      });
      if (answered.ChallengeName === "SOFTWARE_TOKEN_MFA") {
        const next = answered.ChallengeParameters as Record<string, string> | undefined;
        if (typeof answered.Session !== "string")
          throw new PutmanPlusAuthError(
            "Unknown",
            "The Stoke account service returned an incomplete sign-in.",
          );
        return {
          kind: "totp",
          challenge: {
            session: answered.Session,
            username: next?.USER_ID_FOR_SRP ?? challenge.USER_ID_FOR_SRP ?? "",
          },
        };
      }
      if (answered.ChallengeName !== undefined)
        throw new PutmanPlusAuthError(
          "Unknown",
          "The Stoke account service asked for an unsupported sign-in step.",
        );
      return { kind: "signedIn", tokens: tokens(answered) };
    },
    /** The second step: the six-digit code from the account's authenticator app. */
    async answerTotp(challenge: PutmanPlusTotpChallenge, code: string) {
      try {
        const answered = await call("RespondToAuthChallenge", {
          ChallengeName: "SOFTWARE_TOKEN_MFA",
          ClientId: clientId,
          Session: challenge.session,
          ChallengeResponses: {
            USERNAME: challenge.username,
            SOFTWARE_TOKEN_MFA_CODE: cleanTotpCode(code),
          },
        });
        if (answered.ChallengeName !== undefined)
          throw new PutmanPlusAuthError(
            "Unknown",
            "The Stoke account service asked for an unsupported sign-in step.",
          );
        return tokens(answered);
      } catch (error) {
        // Cognito answers an expired or spent session with NotAuthorized; the password was right.
        if (
          error instanceof PutmanPlusAuthError &&
          error.code === "NotAuthorized" &&
          /session/i.test(error.message)
        )
          throw new PutmanPlusAuthError("SessionExpired", error.message);
        throw error;
      }
    },
    /** Whether the signed-in account asks for an authenticator code at sign-in. */
    async twoStepEnabled(accessToken: string) {
      const user = await call("GetUser", { AccessToken: accessToken });
      const list = Array.isArray(user.UserMFASettingList) ? user.UserMFASettingList : [];
      return list.includes("SOFTWARE_TOKEN_MFA");
    },
    /** Starts authenticator setup; returns the shared secret for the QR code. */
    async associateTotp(accessToken: string) {
      const result = await call("AssociateSoftwareToken", { AccessToken: accessToken });
      if (typeof result.SecretCode !== "string")
        throw new PutmanPlusAuthError(
          "Unknown",
          "The Stoke account service returned no setup key.",
        );
      return result.SecretCode;
    },
    /** Proves the authenticator works, then makes it required at every sign-in. */
    async enableTotp(accessToken: string, code: string) {
      const verified = await call("VerifySoftwareToken", {
        AccessToken: accessToken,
        UserCode: cleanTotpCode(code),
        FriendlyDeviceName: "Authenticator app",
      });
      if (verified.Status !== "SUCCESS")
        throw new PutmanPlusAuthError("CodeMismatch", "The code did not match.");
      await call("SetUserMFAPreference", {
        AccessToken: accessToken,
        SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true },
      });
    },
    async disableTotp(accessToken: string) {
      await call("SetUserMFAPreference", {
        AccessToken: accessToken,
        SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
      });
    },
    refresh: async (refreshToken: string) =>
      tokens(
        await call("InitiateAuth", {
          AuthFlow: "REFRESH_TOKEN_AUTH",
          ClientId: clientId,
          AuthParameters: { REFRESH_TOKEN: refreshToken },
        }),
        refreshToken,
      ),
    forgotPassword: (address: string) =>
      call("ForgotPassword", { ClientId: clientId, Username: email(address) }).then(
        () => undefined,
      ),
    confirmForgotPassword: (address: string, code: string, password: string) =>
      call("ConfirmForgotPassword", {
        ClientId: clientId,
        Username: email(address),
        ConfirmationCode: code.trim(),
        Password: password,
      }).then(() => undefined),
    changePassword: (accessToken: string, previous: string, password: string) =>
      call("ChangePassword", {
        AccessToken: accessToken,
        PreviousPassword: previous,
        ProposedPassword: password,
      }).then(() => undefined),
    /** Ends this device's session; other devices keep theirs. */
    revoke: (refreshToken: string) =>
      call("RevokeToken", { ClientId: clientId, Token: refreshToken }).then(() => undefined),
  };
}

export type PutmanPlusAuth = ReturnType<typeof createPutmanPlusAuth>;
