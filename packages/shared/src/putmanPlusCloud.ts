import type { PutmanPlusCloudConfig } from "@t3tools/contracts";

export const putmanPlusCloud: PutmanPlusCloudConfig = {
  region: "us-east-1",
  userPoolId: "us-east-1_4WgrJIn1j",
  clientId: "49nb6q18jtnmftcam728fvr6r2",
  apiUrl: "https://k7rss6kzysvitx3w4uohxacgmy0obfmi.lambda-url.us-east-1.on.aws",
  socketUrl: "wss://dtwf9qwd0d.execute-api.us-east-1.amazonaws.com/v1",
};

/**
 * Hosts PutmanPlus calls with fetch. They send CORS headers only when a request carries
 * `Origin`, so the desktop must not strip it on the way to them.
 */
export const putmanPlusHttpHostnames: readonly string[] = [
  `cognito-idp.${putmanPlusCloud.region}.amazonaws.com`,
  new URL(putmanPlusCloud.apiUrl).hostname,
];
