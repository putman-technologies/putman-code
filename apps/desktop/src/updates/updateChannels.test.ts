import { assert, describe, it } from "@effect/vitest";

import { isNightlyDesktopVersion, isSideBySidePreviewVersion } from "./updateChannels.ts";
import { resolveDesktopBaseDir } from "../app/DesktopStatePaths.ts";
import * as Option from "effect/Option";

const join = (...parts: string[]) => parts.join("/");

describe("side-by-side preview builds", () => {
  it("recognizes preview versions only", () => {
    assert.isTrue(isSideBySidePreviewVersion("1.0.0-beta.16-preview.20261214.1"));
    assert.isTrue(isSideBySidePreviewVersion("1.0.0-preview.20261214.3"));
    assert.isFalse(isSideBySidePreviewVersion("1.0.0-beta.16"));
    assert.isFalse(isSideBySidePreviewVersion("1.0.0-nightly.20261214.1"));
    assert.isFalse(isNightlyDesktopVersion("1.0.0-beta.16"));
  });

  it("keeps preview data out of the released app's folder", () => {
    const base = (sideBySidePreview: boolean) =>
      resolveDesktopBaseDir({
        homeDirectory: "/Users/me",
        joinPath: join,
        t3Home: Option.none(),
        sideBySidePreview,
      });
    assert.strictEqual(base(false), "/Users/me/.putman-code");
    assert.strictEqual(base(true), "/Users/me/.putman-code-preview");
    assert.strictEqual(
      resolveDesktopBaseDir({
        homeDirectory: "/Users/me",
        joinPath: join,
        t3Home: Option.some("/tmp/custom"),
        sideBySidePreview: true,
      }),
      "/tmp/custom",
    );
  });
});
