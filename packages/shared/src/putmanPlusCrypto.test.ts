import { describe, expect, it } from "vite-plus/test";

import {
  boxPublicKey,
  createAccountKeys,
  createBoxKeyPair,
  decryptValue,
  encryptValue,
  formatRecoveryKey,
  openBox,
  parseRecoveryKey,
  replaceRecoveryKey,
  rewrapForPassword,
  sealToBox,
  unlockWithPassword,
  unlockWithRecoveryKey,
} from "./putmanPlusCrypto.ts";

describe("PutmanPlus end-to-end keys", () => {
  it("unlocks with the password or the recovery key, and with neither after a wrong guess", async () => {
    const { accountKey, recoveryKey, envelope } = await createAccountKeys("correct horse battery");
    expect(await unlockWithPassword(envelope, "correct horse battery")).toEqual(accountKey);
    expect(unlockWithRecoveryKey(envelope, recoveryKey.toLowerCase().replaceAll("-", " "))).toEqual(
      accountKey,
    );
    await expect(unlockWithPassword(envelope, "wrong horse battery")).rejects.toThrow();
  });

  it("keeps the recovery key working after a password reset, and retires it when replaced", async () => {
    const { accountKey, recoveryKey, envelope } = await createAccountKeys("first password!");
    const reset = await rewrapForPassword(envelope, accountKey, "second password!");
    expect(await unlockWithPassword(reset, "second password!")).toEqual(accountKey);
    expect(unlockWithRecoveryKey(reset, recoveryKey)).toEqual(accountKey);
    const replaced = replaceRecoveryKey(reset, accountKey);
    expect(() => unlockWithRecoveryKey(replaced.envelope, recoveryKey)).toThrow();
    expect(unlockWithRecoveryKey(replaced.envelope, replaced.recoveryKey)).toEqual(accountKey);
  });

  it("round-trips recovery keys, reading O as 0 and I or L as 1", () => {
    const bytes = Uint8Array.from({ length: 32 }, (_, index) => index * 7);
    const text = formatRecoveryKey(bytes);
    expect(text).toMatch(/^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/);
    expect(parseRecoveryKey(text.replaceAll("0", "O").replaceAll("1", "l"))).toEqual(bytes);
  });

  it("binds an encrypted value to its item", async () => {
    const { accountKey } = await createAccountKeys("correct horse battery");
    const sealed = encryptValue(accountKey, "secret#provider:claude:apiKey", '"sk-test"');
    expect(decryptValue(accountKey, "secret#provider:claude:apiKey", sealed)).toBe('"sk-test"');
    expect(() => decryptValue(accountKey, "secret#provider:codex:apiKey", sealed)).toThrow();
  });
});

describe("device boxes", () => {
  it("opens only with the device's secret key and only under the label it was sealed for", () => {
    const phone = createBoxKeyPair();
    const other = createBoxKeyPair();
    expect(boxPublicKey(phone.secretKey)).toBe(phone.publicKey);
    const sealed = sealToBox(phone.publicKey, "secret#connect-grant:a:b", "pairing link");
    expect(openBox(phone.secretKey, "secret#connect-grant:a:b", sealed)).toBe("pairing link");
    expect(() => openBox(other.secretKey, "secret#connect-grant:a:b", sealed)).toThrow();
    expect(() => openBox(phone.secretKey, "secret#connect-grant:a:c", sealed)).toThrow();
  });

  it("refuses keys that are not X25519 public keys", () => {
    expect(() => sealToBox(btoa("short"), "label", "x")).toThrow();
    expect(() =>
      sealToBox(btoa(String.fromCharCode(...new Uint8Array(32))), "label", "x"),
    ).toThrow();
  });
});
