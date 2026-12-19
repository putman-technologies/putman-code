// oxlint-disable effecttsgo/node-builtin-import -- signing is checked against a real RSA key
import * as NodeCrypto from "node:crypto";

import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  decodeFcmServiceAccount,
  isUnregisteredFcmResponse,
  signFcmAssertion,
} from "./FcmSender.ts";

const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = {
  project_id: "putmancode-test",
  client_email: "firebase-adminsdk@putmancode-test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

describe("signFcmAssertion", () => {
  it("signs an RS256 JWT for the FCM scope that Google can verify", () => {
    const jwt = signFcmAssertion(account, 1_800_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    expect(
      NodeCrypto.verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${claims}`),
        NodeCrypto.createPublicKey(publicKey.export({ type: "spki", format: "pem" })),
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
  });
});

describe("decodeFcmServiceAccount", () => {
  it("reads a Firebase key file and rejects other JSON", () => {
    const file = JSON.stringify({ type: "service_account", private_key_id: "x", ...account });
    expect(Option.getOrNull(decodeFcmServiceAccount(file))?.project_id).toBe("putmancode-test");
    expect(Option.isNone(decodeFcmServiceAccount(JSON.stringify({ project_info: {} })))).toBe(true);
    expect(Option.isNone(decodeFcmServiceAccount("not json"))).toBe(true);
  });
});

describe("isUnregisteredFcmResponse", () => {
  const fcmError = (errorCode: string) => ({
    error: {
      status: "NOT_FOUND",
      details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode }],
    },
  });

  it("forgets a token only when FCM says it is unregistered", () => {
    expect(isUnregisteredFcmResponse(404, fcmError("UNREGISTERED"))).toBe(true);
    expect(isUnregisteredFcmResponse(400, fcmError("INVALID_ARGUMENT"))).toBe(false);
    expect(isUnregisteredFcmResponse(404, { error: { status: "NOT_FOUND" } })).toBe(false);
    expect(isUnregisteredFcmResponse(500, null)).toBe(false);
    expect(isUnregisteredFcmResponse(200, fcmError("UNREGISTERED"))).toBe(false);
  });
});
