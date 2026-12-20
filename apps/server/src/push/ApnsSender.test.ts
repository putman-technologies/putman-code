// oxlint-disable effecttsgo/node-builtin-import -- the tests need real EC and RSA keys
import * as NodeCrypto from "node:crypto";

import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { apnsKeyIdFromFileName, decodeApnsKey, isUnregisteredApnsResponse } from "./ApnsSender.ts";

const pem = (key: NodeCrypto.KeyObject) => key.export({ type: "pkcs8", format: "pem" }).toString();

describe("Apple push keys", () => {
  it("reads the key id from the file name Apple gives a downloaded key", () => {
    expect(apnsKeyIdFromFileName("AuthKey_ABCDE12345.p8")).toEqual(Option.some("ABCDE12345"));
    expect(apnsKeyIdFromFileName("AuthKey_short.p8")).toEqual(Option.none());
    expect(apnsKeyIdFromFileName("fcm-service-account.json")).toEqual(Option.none());
  });

  it("accepts only an elliptic-curve private key", () => {
    const ec = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    const rsa = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const input = { keyId: "ABCDE12345", teamId: "2NZKUVA6F5" };
    expect(Option.isSome(decodeApnsKey({ ...input, privateKey: pem(ec) }))).toBe(true);
    expect(Option.isNone(decodeApnsKey({ ...input, privateKey: pem(rsa) }))).toBe(true);
    expect(Option.isNone(decodeApnsKey({ ...input, privateKey: "not a key" }))).toBe(true);
  });
});

describe("isUnregisteredApnsResponse", () => {
  it("forgets a phone only when Apple says the app is gone", () => {
    expect(isUnregisteredApnsResponse(410, JSON.stringify({ reason: "Unregistered" }))).toBe(true);
    expect(isUnregisteredApnsResponse(400, JSON.stringify({ reason: "BadDeviceToken" }))).toBe(
      false,
    );
    expect(
      isUnregisteredApnsResponse(403, JSON.stringify({ reason: "InvalidProviderToken" })),
    ).toBe(false);
    expect(isUnregisteredApnsResponse(200, "")).toBe(false);
  });
});
