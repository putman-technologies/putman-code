import { describe, expect, it } from "vite-plus/test";

import { matchRoute } from "./routes.ts";

describe("matchRoute", () => {
  it("matches each route on its whole path", () => {
    expect(matchRoute("DELETE", "/v1/account")).toEqual({ _tag: "DeleteAccount" });
    expect(matchRoute("POST", "/v1/items")).toEqual({ _tag: "Push" });
    expect(matchRoute("PUT", "/v1/devices/device-aaaaaaaa")).toEqual({
      _tag: "PutDevice",
      id: "device-aaaaaaaa",
    });
  });

  it("never lets a longer path reach account deletion", () => {
    expect(matchRoute("DELETE", "/v1/account/devices")).toBeNull();
    expect(matchRoute("DELETE", "/v1/account/")).toBeNull();
    expect(matchRoute("DELETE", "/v1/devices/device-aaaaaaaa/extra")).toBeNull();
  });

  it("rejects unknown versions, methods and device ids", () => {
    expect(matchRoute("DELETE", "/v2/account")).toBeNull();
    expect(matchRoute("GET", "/v1/account")).toBeNull();
    expect(matchRoute("PUT", "/v1/devices/bad id")).toBeNull();
  });

  it("matches chat backups only by a full SHA-256 blob id", () => {
    const blob = "a".repeat(64);
    expect(matchRoute("PUT", `/v1/chats/${blob}`)).toEqual({ _tag: "PutChat", id: blob });
    expect(matchRoute("GET", `/v1/chats/${blob}`)).toEqual({ _tag: "GetChat", id: blob });
    expect(matchRoute("GET", "/v1/chats/abc")).toBeNull();
    expect(matchRoute("DELETE", `/v1/chats/${blob}/x`)).toBeNull();
  });
});
