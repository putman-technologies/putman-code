import { describe, expect, it } from "vite-plus/test";

import { describeUpdateErrorCause } from "./DesktopUpdates.ts";
import {
  classifyDesktopUpdateFailure,
  recordDesktopUpdateInstallFailure,
  resolveDesktopUpdateInstallFailureReason,
} from "./updateFailure.ts";

const updaterError = (message: string, code?: string) =>
  Object.assign(new Error(message), code === undefined ? {} : { code });

describe("classifyDesktopUpdateFailure", () => {
  it.each([
    [
      "Squirrel.Mac rejecting a build signed by another identity",
      updaterError(
        "Code signature at URL file:///Applications/PutmanCode.app/ did not pass validation: code failed to satisfy specified code requirement(s)",
      ),
      "signature",
    ],
    [
      "an NSIS installer signed by someone else",
      updaterError(
        "New version 1.0.0 is not signed by the application owner: publisherNames: Putman",
        "ERR_UPDATER_INVALID_SIGNATURE",
      ),
      "signature",
    ],
    [
      "a release without its feed file",
      updaterError(
        "Cannot find latest-mac.yml in the latest release artifacts (https://github.com/o/r/releases/download/v1.0.0/latest-mac.yml): HttpError: 404",
        "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
      ),
      "missing-release-file",
    ],
    [
      "an installer asset that is gone",
      Object.assign(updaterError("404 Not Found"), { code: "HTTP_ERROR_404" }),
      "missing-release-file",
    ],
    ["a dropped connection", updaterError("net::ERR_CONNECTION_RESET"), null],
    ["a server error", Object.assign(updaterError("503"), { code: "HTTP_ERROR_503" }), null],
  ])("classifies %s", (_name, cause, expected) => {
    expect(classifyDesktopUpdateFailure(describeUpdateErrorCause(cause))).toBe(expected);
  });
});

describe("resolveDesktopUpdateInstallFailureReason", () => {
  it("asks for the installer on the second failed install of the same version", () => {
    const first = recordDesktopUpdateInstallFailure(null, "1.2.4");
    const second = recordDesktopUpdateInstallFailure(first, "1.2.4");
    const newer = recordDesktopUpdateInstallFailure(second, "1.2.5");
    expect(resolveDesktopUpdateInstallFailureReason("Error: busy", first)).toBeNull();
    expect(resolveDesktopUpdateInstallFailureReason("Error: busy", second)).toBe(
      "repeated-failure",
    );
    expect(resolveDesktopUpdateInstallFailureReason("Error: busy", newer)).toBeNull();
    expect(
      resolveDesktopUpdateInstallFailureReason("Error: code requirement(s) not met", first),
    ).toBe("signature");
  });
});
