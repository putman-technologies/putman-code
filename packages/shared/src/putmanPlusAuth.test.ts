import { describe, expect, it } from "vite-plus/test";

import { createPutmanPlusClient, type PutmanPlusSession } from "./putmanPlusSync.ts";
import {
  cleanTotpCode,
  createPutmanPlusAuth,
  modPow,
  padHex,
  passwordClaim,
  PutmanPlusAuthError,
  SRP_N,
  srpTimestamp,
  totpSetupUri,
} from "./putmanPlusAuth.ts";

describe("Cognito SRP", () => {
  it("pads hex the way Cognito hashes it", () => {
    expect(padHex(0xabcn)).toBe("0abc");
    expect(padHex(0x7fn)).toBe("7f");
    expect(padHex(0x80n)).toBe("0080");
  });

  it("formats the signed timestamp without a zero-padded day", () => {
    // oxlint-disable-next-line effecttsgo/global-date -- srpTimestamp formats a plain Date.
    expect(srpTimestamp(new Date(Date.UTC(2026, 11, 7, 3, 5, 9)))).toBe(
      "Mon Dec 7 03:05:09 UTC 2026",
    );
  });

  it("signs the password claim exactly like amazon-cognito-identity-js", () => {
    const serverB = (modPow(2n, BigInt("0x" + "7b".repeat(48)), SRP_N) + 0x12345n) % SRP_N;
    expect(
      passwordClaim({
        poolName: "4WgrJIn1j",
        userId: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
        password: "correct horse battery",
        a: BigInt("0x" + "5a".repeat(64)),
        saltHex: "8c1f2e3d4c5b6a79",
        serverBHex: serverB.toString(16),
        secretBlock: btoa("secret-block-bytes"),
        timestamp: "Mon Dec 7 03:45:22 UTC 2026",
      }),
    ).toBe("dJTz7Ol8M/znM4pyPBFhusjQ0Nxw70yUTHVEtU5VS2Y=");
  });
});

type Call = { readonly operation: string; readonly body: Record<string, unknown> };
type Reply = Record<string, unknown> | { readonly error: string; readonly message?: string };

/** A stand-in for Cognito's JSON API that answers each operation from a script. */
function fakeCognito(script: Record<string, Reply | ((body: Record<string, unknown>) => Reply)>) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    if (!url.includes("cognito-idp")) {
      const route = `${init.method ?? "GET"} ${new URL(url).pathname}`;
      calls.push({ operation: route, body: init.body ? JSON.parse(String(init.body)) : {} });
      const entry = script[route];
      const reply = typeof entry === "function" ? entry(calls.at(-1)!.body) : (entry ?? {});
      return new Response(JSON.stringify(reply), { status: 200 });
    }
    const operation = String((init.headers as Record<string, string>)["X-Amz-Target"]).replace(
      "AWSCognitoIdentityProviderService.",
      "",
    );
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ operation, body });
    const entry = script[operation];
    const reply = typeof entry === "function" ? entry(body) : entry;
    if (!reply) return new Response(JSON.stringify({ __type: "Unscripted" }), { status: 400 });
    if ("error" in reply)
      return new Response(JSON.stringify({ __type: reply.error, message: reply.message ?? "" }), {
        status: 400,
      });
    return new Response(JSON.stringify(reply), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

const srpChallenge = {
  ChallengeName: "PASSWORD_VERIFIER",
  ChallengeParameters: {
    USER_ID_FOR_SRP: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
    SALT: "8c1f2e3d4c5b6a79",
    SRP_B: ((modPow(2n, BigInt("0x" + "7b".repeat(48)), SRP_N) + 0x12345n) % SRP_N).toString(16),
    SECRET_BLOCK: btoa("secret-block-bytes"),
  },
};
const signedIn = {
  AuthenticationResult: { AccessToken: "access", RefreshToken: "refresh", ExpiresIn: 3600 },
};
const totpChallenge = {
  ChallengeName: "SOFTWARE_TOKEN_MFA",
  Session: "mfa-session",
  ChallengeParameters: { USER_ID_FOR_SRP: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" },
};
const options = { region: "us-east-1", userPoolId: "us-east-1_4WgrJIn1j", clientId: "client" };

describe("2-step sign-in", () => {
  it("signs straight in when the account has no authenticator", async () => {
    const cognito = fakeCognito({ InitiateAuth: srpChallenge, RespondToAuthChallenge: signedIn });
    const auth = createPutmanPlusAuth({ ...options, fetch: cognito.fetch, now: () => 0 });
    const step = await auth.signIn("Me@Example.com", "correct horse battery");
    expect(step.kind).toBe("signedIn");
    expect(step.kind === "signedIn" && step.tokens.refreshToken).toBe("refresh");
  });

  it("asks for the authenticator code after the password, then answers Cognito's challenge", async () => {
    const cognito = fakeCognito({
      InitiateAuth: srpChallenge,
      RespondToAuthChallenge: (body) =>
        body.ChallengeName === "PASSWORD_VERIFIER" ? totpChallenge : signedIn,
    });
    const auth = createPutmanPlusAuth({ ...options, fetch: cognito.fetch });
    const step = await auth.signIn("me@example.com", "correct horse battery");
    expect(step).toEqual({
      kind: "totp",
      challenge: { session: "mfa-session", username: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0" },
    });
    if (step.kind !== "totp") return;
    const tokens = await auth.answerTotp(step.challenge, " 123 456 ");
    expect(tokens.accessToken).toBe("access");
    expect(cognito.calls.at(-1)).toEqual({
      operation: "RespondToAuthChallenge",
      body: {
        ChallengeName: "SOFTWARE_TOKEN_MFA",
        ClientId: "client",
        Session: "mfa-session",
        ChallengeResponses: {
          USERNAME: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
          SOFTWARE_TOKEN_MFA_CODE: "123456",
        },
      },
    });
  });

  it("reports a wrong code and an expired session differently", async () => {
    const challenge = { session: "s", username: "u" };
    const wrong = fakeCognito({ RespondToAuthChallenge: { error: "CodeMismatchException" } });
    await expect(
      createPutmanPlusAuth({ ...options, fetch: wrong.fetch }).answerTotp(challenge, "000000"),
    ).rejects.toMatchObject({ code: "CodeMismatch" });
    const expired = fakeCognito({
      RespondToAuthChallenge: {
        error: "NotAuthorizedException",
        message: "Invalid session for the user, session is expired.",
      },
    });
    await expect(
      createPutmanPlusAuth({ ...options, fetch: expired.fetch }).answerTotp(challenge, "000000"),
    ).rejects.toMatchObject({ code: "SessionExpired" });
  });

  it("refuses sign-in steps it doesn't know instead of guessing", async () => {
    const cognito = fakeCognito({
      InitiateAuth: srpChallenge,
      RespondToAuthChallenge: { ChallengeName: "SMS_MFA", Session: "s" },
    });
    await expect(
      createPutmanPlusAuth({ ...options, fetch: cognito.fetch }).signIn("me@example.com", "pw"),
    ).rejects.toBeInstanceOf(PutmanPlusAuthError);
  });

  it("turns the authenticator on only after a code checks out", async () => {
    const cognito = fakeCognito({
      VerifySoftwareToken: { Status: "SUCCESS" },
      SetUserMFAPreference: {},
    });
    const auth = createPutmanPlusAuth({ ...options, fetch: cognito.fetch });
    await auth.enableTotp("access", "123456");
    expect(cognito.calls.map((call) => call.operation)).toEqual([
      "VerifySoftwareToken",
      "SetUserMFAPreference",
    ]);
    expect(cognito.calls[1]?.body).toEqual({
      AccessToken: "access",
      SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true },
    });

    const failing = fakeCognito({ VerifySoftwareToken: { Status: "ERROR" } });
    await expect(
      createPutmanPlusAuth({ ...options, fetch: failing.fetch }).enableTotp("access", "1"),
    ).rejects.toMatchObject({ code: "CodeMismatch" });
    expect(failing.calls.map((call) => call.operation)).toEqual(["VerifySoftwareToken"]);

    const wrong = fakeCognito({
      VerifySoftwareToken: { error: "EnableSoftwareTokenMFAException" },
    });
    await expect(
      createPutmanPlusAuth({ ...options, fetch: wrong.fetch }).enableTotp("access", "1"),
    ).rejects.toMatchObject({ code: "CodeMismatch" });
  });

  it("says so when the user pool doesn't offer authenticator apps", async () => {
    const cognito = fakeCognito({
      AssociateSoftwareToken: {
        error: "InvalidParameterException",
        message: "Software token MFA is not enabled for this user pool.",
      },
    });
    await expect(
      createPutmanPlusAuth({ ...options, fetch: cognito.fetch }).associateTotp("access"),
    ).rejects.toMatchObject({ code: "TwoStepUnavailable" });
  });

  it("reads whether the account uses an authenticator", async () => {
    const on = fakeCognito({ GetUser: { UserMFASettingList: ["SOFTWARE_TOKEN_MFA"] } });
    expect(await createPutmanPlusAuth({ ...options, fetch: on.fetch }).twoStepEnabled("a")).toBe(
      true,
    );
    const off = fakeCognito({ GetUser: { Username: "u" } });
    expect(await createPutmanPlusAuth({ ...options, fetch: off.fetch }).twoStepEnabled("a")).toBe(
      false,
    );
  });

  it("builds the otpauth link authenticator apps read", () => {
    expect(totpSetupUri(" Me@Example.com ", "ABCDEF234567")).toBe(
      "otpauth://totp/PutmanPlus:me%40example.com?secret=ABCDEF234567&issuer=PutmanPlus&algorithm=SHA1&digits=6&period=30",
    );
    expect(cleanTotpCode("12 34-56")).toBe("123456");
  });
});

class QuietSocket {
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send() {}
  close() {}
}

function client(cognito: ReturnType<typeof fakeCognito>) {
  let saved: PutmanPlusSession | null = null;
  return createPutmanPlusClient({
    deviceId: "phone-1",
    device: { name: "iPhone", platform: "ios" },
    adapters: [],
    fetch: cognito.fetch,
    WebSocket: QuietSocket as unknown as typeof WebSocket,
    storage: {
      readSession: async () => saved,
      writeSession: async (session) => {
        saved = session;
      },
      clearSession: async () => {
        saved = null;
      },
      readState: () => null,
      writeState: () => undefined,
    },
  });
}

describe("PutmanPlus client with 2-step sign-in", () => {
  it("waits for the code, lets a wrong code be retried, and restarts an expired session", async () => {
    const answers = [
      { error: "CodeMismatchException" },
      {
        error: "NotAuthorizedException",
        message: "Invalid session for the user, session is expired.",
      },
      signedIn,
    ];
    let envelope: unknown = null;
    const cognito = fakeCognito({
      InitiateAuth: srpChallenge,
      RespondToAuthChallenge: (body) =>
        body.ChallengeName === "PASSWORD_VERIFIER" ? totpChallenge : answers.shift()!,
      RevokeToken: {},
      "GET /v1/keys": () => ({ envelope, revision: envelope ? 1 : 0 }),
      "PUT /v1/keys": (body) => {
        envelope = body.envelope;
        return { revision: 1 };
      },
      "GET /v1/items": { items: [], seq: 0, more: false },
    });
    const plus = client(cognito);
    expect(await plus.signIn("me@example.com", "correct horse battery")).toEqual({
      needsCode: true,
    });
    expect(plus.getStatus().state).toBe("signedOut");
    await expect(plus.confirmSignInCode("000000")).rejects.toMatchObject({ code: "CodeMismatch" });
    const result = await plus.confirmSignInCode("123456");
    expect(result.recoveryKey).toBeTypeOf("string");
    expect(plus.getStatus()).toMatchObject({ email: "me@example.com", keys: "ready" });
    // The expired session sent the password step again before the code went through.
    expect(cognito.calls.filter((call) => call.operation === "InitiateAuth")).toHaveLength(2);
    await plus.signOut();
    await expect(plus.confirmSignInCode("123456")).rejects.toMatchObject({
      code: "SessionExpired",
    });
  });

  it("turns 2-step sign-in off only after Cognito accepts the password", async () => {
    let passwordRight = true;
    const cognito = fakeCognito({
      InitiateAuth: srpChallenge,
      RespondToAuthChallenge: (body) =>
        body.ChallengeName === "PASSWORD_VERIFIER"
          ? passwordRight
            ? totpChallenge
            : { error: "NotAuthorizedException", message: "Incorrect username or password." }
          : signedIn,
      SetUserMFAPreference: {},
      RevokeToken: {},
      "GET /v1/keys": { envelope: null, revision: 0 },
      "PUT /v1/keys": { revision: 1 },
      "GET /v1/items": { items: [], seq: 0, more: false },
    });
    const plus = client(cognito);
    await plus.signIn("me@example.com", "correct horse battery");
    await plus.confirmSignInCode("123456");
    passwordRight = false;
    await expect(plus.twoStep.turnOff("guess")).rejects.toMatchObject({ code: "NotAuthorized" });
    expect(cognito.calls.some((call) => call.operation === "SetUserMFAPreference")).toBe(false);
    passwordRight = true;
    await plus.twoStep.turnOff("correct horse battery");
    expect(cognito.calls.find((call) => call.operation === "SetUserMFAPreference")?.body).toEqual({
      AccessToken: "access",
      SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    });
    await plus.signOut();
  });
});
