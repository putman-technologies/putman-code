import { describe, expect, it } from "vite-plus/test";

import { modPow, padHex, passwordClaim, SRP_N, srpTimestamp } from "./putmanPlusAuth.ts";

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
