// oxlint-disable effecttsgo/extends-native-error -- Thrown from plain functions that web and mobile await outside an Effect runtime.
import type { PutmanPlusKeyEnvelope } from "@t3tools/contracts";
import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { hmac } from "@noble/hashes/hmac";
import { scryptAsync } from "@noble/hashes/scrypt";
import { sha256 } from "@noble/hashes/sha2";
import { concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils";

/**
 * End-to-end encryption for PutmanPlus. One random account key encrypts every secret item. The
 * cloud stores that key only wrapped twice: by a key derived from the password, and by the
 * recovery key, so neither AWS nor an admin can read secrets, and a forgotten password plus the
 * recovery key still restores them.
 */

// 2^16 scrypt costs 64 MiB and about a second in a browser; phones derive it once per sign-in.
const KDF = { name: "scrypt", logN: 16, r: 8, p: 1 } as const;
const WRAP_AAD = utf8ToBytes("putmanplus account key v1");
const RECOVERY_INFO = "putmanplus recovery key v1";
const VALUE_PREFIX = "e1.";
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const toBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary);
};
export const fromBase64 = (text: string) =>
  Uint8Array.from(globalThis.atob(text), (char) => char.charCodeAt(0));

export class PutmanPlusKeyError extends Error {}

function seal(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array) {
  const nonce = randomBytes(24);
  return concatBytes(nonce, xchacha20poly1305(key, nonce, aad).encrypt(plaintext));
}

function open(key: Uint8Array, sealed: Uint8Array, aad: Uint8Array) {
  if (sealed.length < 24 + 16) throw new PutmanPlusKeyError("Sealed data is too short.");
  try {
    return xchacha20poly1305(key, sealed.subarray(0, 24), aad).decrypt(sealed.subarray(24));
  } catch {
    throw new PutmanPlusKeyError("The key does not match.");
  }
}

/** Crockford base32 in groups of four, so it reads aloud and survives retyping. */
export function formatRecoveryKey(bytes: Uint8Array) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g)!.join("-");
}

export function parseRecoveryKey(text: string) {
  const clean = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== 52 || [...clean].some((char) => !ALPHABET.includes(char)))
    throw new PutmanPlusKeyError("That is not a Stoke account recovery key.");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(bytes.slice(0, 32));
}

/** Reports scrypt progress from 0 to 1; phones without a JIT take many seconds per derivation. */
export type KeyProgress = (fraction: number) => void;

const passwordKey = (
  password: string,
  kdf: PutmanPlusKeyEnvelope["kdf"],
  onProgress?: KeyProgress,
) =>
  scryptAsync(utf8ToBytes(password.normalize("NFKC")), fromBase64(kdf.salt), {
    N: 2 ** kdf.logN,
    r: kdf.r,
    p: kdf.p,
    dkLen: 32,
    ...(onProgress ? { onProgress } : {}),
  });
const recoveryKeyBytes = (recovery: Uint8Array) =>
  hkdf(sha256, recovery, undefined, RECOVERY_INFO, 32);

async function wrapForPassword(accountKey: Uint8Array, password: string, onProgress?: KeyProgress) {
  const kdf = { ...KDF, salt: toBase64(randomBytes(16)) };
  return {
    kdf,
    byPassword: toBase64(seal(await passwordKey(password, kdf, onProgress), accountKey, WRAP_AAD)),
  };
}

function wrapForRecovery(accountKey: Uint8Array) {
  const recovery = randomBytes(32);
  return {
    recoveryKey: formatRecoveryKey(recovery),
    byRecoveryKey: toBase64(seal(recoveryKeyBytes(recovery), accountKey, WRAP_AAD)),
  };
}

export const keyCheckValue = (accountKey: Uint8Array) =>
  toBase64(hmac(sha256, accountKey, utf8ToBytes("putmanplus key check v1")));

/** A new account key with its envelope and the recovery key to show the user once. */
export async function createAccountKeys(password: string, onProgress?: KeyProgress) {
  const accountKey = randomBytes(32);
  const { recoveryKey, byRecoveryKey } = wrapForRecovery(accountKey);
  const envelope: PutmanPlusKeyEnvelope = {
    version: 1,
    ...(await wrapForPassword(accountKey, password, onProgress)),
    byRecoveryKey,
    keyCheck: keyCheckValue(accountKey),
  };
  return { accountKey, recoveryKey, envelope };
}

export const unlockWithPassword = async (
  envelope: PutmanPlusKeyEnvelope,
  password: string,
  onProgress?: KeyProgress,
) =>
  open(
    await passwordKey(password, envelope.kdf, onProgress),
    fromBase64(envelope.byPassword),
    WRAP_AAD,
  );

export const unlockWithRecoveryKey = (envelope: PutmanPlusKeyEnvelope, recoveryKey: string) =>
  open(
    recoveryKeyBytes(parseRecoveryKey(recoveryKey)),
    fromBase64(envelope.byRecoveryKey),
    WRAP_AAD,
  );

/** After a password change or reset; the recovery key keeps working. */
export const rewrapForPassword = async (
  envelope: PutmanPlusKeyEnvelope,
  accountKey: Uint8Array,
  password: string,
  onProgress?: KeyProgress,
): Promise<PutmanPlusKeyEnvelope> => ({
  ...envelope,
  ...(await wrapForPassword(accountKey, password, onProgress)),
});

/** Replaces the recovery key; the old one stops working once the envelope is saved. */
export function replaceRecoveryKey(envelope: PutmanPlusKeyEnvelope, accountKey: Uint8Array) {
  const { recoveryKey, byRecoveryKey } = wrapForRecovery(accountKey);
  return { recoveryKey, envelope: { ...envelope, byRecoveryKey } };
}

const itemAad = (key: string) => utf8ToBytes(`putmanplus item v1 ${key}`);

/** Encrypts an item value, bound to its `collection#id` so ciphertexts cannot be swapped. */
export const encryptValue = (accountKey: Uint8Array, key: string, plaintext: string) =>
  VALUE_PREFIX + toBase64(seal(accountKey, utf8ToBytes(plaintext), itemAad(key)));

export function decryptValue(accountKey: Uint8Array, key: string, value: string) {
  if (!value.startsWith(VALUE_PREFIX)) throw new PutmanPlusKeyError("Not an encrypted value.");
  return new TextDecoder().decode(
    open(accountKey, fromBase64(value.slice(VALUE_PREFIX.length)), itemAad(key)),
  );
}

/** A stable stand-in for a secret in local sync state, so plaintext never lands there. */
export const fingerprint = (accountKey: Uint8Array, key: string, plaintext: string) =>
  "fp." + toBase64(hmac(sha256, accountKey, utf8ToBytes(`${key}\n${plaintext}`)));

const BOX_PREFIX = "b1.";
const BOX_INFO = "putmanplus device box v1";

/**
 * A device's own X25519 key pair, kept on that device only. The account key opens everything in
 * the account, and the password opens the account key, so data meant for one device is sealed to
 * its public key instead: someone holding only the password can't read it.
 */
export function createBoxKeyPair() {
  const secretKey = x25519.utils.randomPrivateKey();
  return { secretKey: toBase64(secretKey), publicKey: toBase64(x25519.getPublicKey(secretKey)) };
}

export const boxPublicKey = (secretKey: string) =>
  toBase64(x25519.getPublicKey(fromBase64(secretKey)));

/** Whether text is a base64 X25519 public key, before anything is sealed to it. */
export function isBoxPublicKey(value: string) {
  try {
    return fromBase64(value).length === 32;
  } catch {
    return false;
  }
}

const boxKey = (shared: Uint8Array, ephemeral: Uint8Array, recipient: Uint8Array) =>
  hkdf(sha256, shared, concatBytes(ephemeral, recipient), BOX_INFO, 32);

/** Seals text so only the holder of `publicKey`'s secret key opens it; `label` binds where it lives. */
export function sealToBox(publicKey: string, label: string, plaintext: string) {
  const recipient = fromBase64(publicKey);
  if (recipient.length !== 32) throw new PutmanPlusKeyError("Not a device key.");
  const ephemeralSecret = x25519.utils.randomPrivateKey();
  const ephemeral = x25519.getPublicKey(ephemeralSecret);
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(ephemeralSecret, recipient);
  } catch {
    throw new PutmanPlusKeyError("Not a device key.");
  }
  const sealed = seal(boxKey(shared, ephemeral, recipient), utf8ToBytes(plaintext), itemAad(label));
  return BOX_PREFIX + toBase64(concatBytes(ephemeral, sealed));
}

export function openBox(secretKey: string, label: string, value: string) {
  if (!value.startsWith(BOX_PREFIX)) throw new PutmanPlusKeyError("Not a sealed value.");
  const bytes = fromBase64(value.slice(BOX_PREFIX.length));
  if (bytes.length < 32) throw new PutmanPlusKeyError("Sealed data is too short.");
  const secret = fromBase64(secretKey);
  const ephemeral = bytes.subarray(0, 32);
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(secret, ephemeral);
  } catch {
    throw new PutmanPlusKeyError("The key does not match.");
  }
  const key = boxKey(shared, ephemeral, x25519.getPublicKey(secret));
  return new TextDecoder().decode(open(key, bytes.subarray(32), itemAad(label)));
}
