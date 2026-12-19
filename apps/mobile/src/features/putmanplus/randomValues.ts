import { getRandomValues } from "expo-crypto";

// Hermes has no Web Crypto. @noble reads globalThis.crypto when it loads, so this runs first.
if (typeof globalThis.crypto?.getRandomValues !== "function") {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { ...globalThis.crypto, getRandomValues },
  });
}
