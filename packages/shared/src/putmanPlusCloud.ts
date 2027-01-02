import type { PutmanPlusCloudConfig } from "@t3tools/contracts";

export const putmanPlusCloud: PutmanPlusCloudConfig = {
  region: "us-east-1",
  userPoolId: "us-east-1_4WgrJIn1j",
  clientId: "49nb6q18jtnmftcam728fvr6r2",
  apiUrl: "https://k7rss6kzysvitx3w4uohxacgmy0obfmi.lambda-url.us-east-1.on.aws",
  socketUrl: "wss://dtwf9qwd0d.execute-api.us-east-1.amazonaws.com/v1",
};

/** Checks Stoke Plus passes. The private half is in Infisical, PutmanCode prod `/stripe`. */
export const stokePlusPassPublicKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA19U+0iGwyx7AQIQPZG/sm3gEoOy3ZHecxL1Xc4CeODI=
-----END PUBLIC KEY-----`;

/**
 * Hosts PutmanPlus calls with fetch. They send CORS headers only when a request carries
 * `Origin`, so the desktop must not strip it on the way to them.
 */
export const putmanPlusHttpHostnames: readonly string[] = [
  `cognito-idp.${putmanPlusCloud.region}.amazonaws.com`,
  new URL(putmanPlusCloud.apiUrl).hostname,
];
