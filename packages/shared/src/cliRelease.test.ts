import { describe, expect, it } from "vite-plus/test";

import {
  cliArchiveTarCommand,
  cliReleaseAssetUrl,
  cliReleaseDownloadBaseUrl,
  desktopUpdateFeedChannel,
  newestCliReleaseVersion,
  parseChecksums,
} from "./cliRelease.ts";

describe("cliRelease", () => {
  it("parses sha256sum output including binary-mode markers", () => {
    const checksums = parseChecksums(
      [
        `${"a".repeat(64)}  t3-1.2.3-linux-x64.tar.gz`,
        `${"B".repeat(64)} *t3-1.2.3-win32-x64.zip`,
        "not a checksum line",
        "",
      ].join("\n"),
    );
    expect(checksums.get("t3-1.2.3-linux-x64.tar.gz")).toBe("a".repeat(64));
    expect(checksums.get("t3-1.2.3-win32-x64.zip")).toBe("b".repeat(64));
    expect(checksums.size).toBe(2);
  });

  it("extracts with the System32 bsdtar on Windows and plain tar elsewhere", () => {
    expect(cliArchiveTarCommand("linux", {})).toBe("tar");
    expect(cliArchiveTarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\tar.exe",
    );
    expect(cliArchiveTarCommand("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it("picks the newest non-draft release on the requested channel", () => {
    const releases = [
      { tag_name: "v1.2.4-preview.20260912.9", draft: true },
      { tag_name: "v1.2.4-preview.20260912.8" },
      { tag_name: "v1.2.4-nightly.20260912.7" },
      { tag_name: "desktop-preview" },
      { tag_name: "v1.2.3" },
      { tag_name: "v1.2.3-nightly.20260911.2" },
    ];
    expect(newestCliReleaseVersion(releases, "preview")).toBe("1.2.4-preview.20260912.8");
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("1.2.4-nightly.20260912.7");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("1.2.3");
    expect(newestCliReleaseVersion([{ tag_name: "v1.2.3" }], "preview")).toBeUndefined();
  });

  it("reads betas on the Stable track when beta updates are on, or unset on a beta build", () => {
    expect(desktopUpdateFeedChannel("latest", "1.0.1-beta.2")).toBe("beta");
    expect(desktopUpdateFeedChannel("latest", "1.0.1")).toBe("latest");
    expect(desktopUpdateFeedChannel("latest", "1.0.1", true)).toBe("beta");
    expect(desktopUpdateFeedChannel("latest", "1.0.1-beta.2", false)).toBe("latest");
    expect(desktopUpdateFeedChannel("nightly", "1.0.1-nightly.20261225.1", true)).toBe("nightly");
  });

  it("drops trailing slashes from a base address", () => {
    const slashes = "/".repeat(3);
    expect(cliReleaseDownloadBaseUrl("1.2.3", `https://mirror.test/stoke${slashes}`)).toBe(
      "https://mirror.test/stoke/v1.2.3",
    );
    expect(cliReleaseAssetUrl("1.2.3", "a.zip", `https://mirror.test/stoke${slashes}?t=1`)).toBe(
      "https://mirror.test/stoke/v1.2.3/a.zip?t=1",
    );
  });

  it("downloads from the public downloads home, where betas are the newest builds", () => {
    expect(cliReleaseAssetUrl("1.0.0-beta.35", "SHA256SUMS")).toBe(
      "https://downloads.putmantech.com/stoke/v1.0.0-beta.35/SHA256SUMS",
    );
    // Android builds share the release list but are not server releases.
    expect(
      newestCliReleaseVersion(
        [{ tag_name: "android-v1.0.0-beta.18" }, { tag_name: "v1.0.0-beta.35" }],
        "stable",
      ),
    ).toBe("1.0.0-beta.35");
    const betaFirst = [{ tag_name: "v2.1.0-beta.1" }, { tag_name: "v2.0.4" }];
    expect(newestCliReleaseVersion(betaFirst, "stable")).toBe("2.1.0-beta.1");
    expect(newestCliReleaseVersion(betaFirst, "stable", { skipBetas: true })).toBe("2.0.4");
  });
});
