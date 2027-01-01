import { describe, expect, it } from "@effect/vitest";

import { newerRelease } from "./environmentUpdate.logic.ts";

describe("newerRelease", () => {
  it.each([
    ["offers a newer release on the same channel", "0.0.28", [{ tag_name: "v0.0.29" }], "0.0.29"],
    ["is null when already on the newest release", "0.0.29", [{ tag_name: "v0.0.29" }], null],
    ["skips other channels", "0.0.28", [{ tag_name: "v0.0.30-nightly.20261126.1" }], undefined],
    [
      "skips betas for a full release",
      "0.0.28",
      [{ tag_name: "v0.0.30-beta.1" }, { tag_name: "v0.0.29" }],
      "0.0.29",
    ],
    ["offers a beta to a beta", "0.0.30-beta.1", [{ tag_name: "v0.0.30-beta.2" }], "0.0.30-beta.2"],
    ["skips drafts", "0.0.28", [{ tag_name: "v0.0.29", draft: true }], undefined],
  ])("%s", (_name, current, releases, expected) => {
    expect(newerRelease(current, releases)).toBe(expected);
  });
});
