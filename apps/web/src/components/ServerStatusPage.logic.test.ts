import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  SshConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { serverStatusSettingsLink } from "./ServerStatusPage.logic";

const environmentId = EnvironmentId.make("environment-1");
const base = { environmentId, label: "Host" };

it("opens a saved environment's row, and this app's own servers where each client manages them", () => {
  const ssh = {
    environmentId,
    entry: { target: new SshConnectionTarget({ ...base, connectionId: "ssh-1" }) },
  };
  expect(serverStatusSettingsLink(ssh, true)).toEqual({
    to: "/settings/connections",
    hash: "environment-environment-1",
  });

  const primary = {
    environmentId,
    entry: {
      target: new PrimaryConnectionTarget({
        ...base,
        httpBaseUrl: "http://h",
        wsBaseUrl: "ws://h",
      }),
    },
  };
  expect(serverStatusSettingsLink(primary, true)).toEqual({
    to: "/settings/connections",
    hash: "this-app",
  });
  expect(serverStatusSettingsLink(primary, false)).toEqual({
    to: "/settings/access",
    machine: environmentId,
  });

  const wsl = {
    environmentId,
    entry: { target: new BearerConnectionTarget({ ...base, connectionId: "local:wsl:default" }) },
  };
  expect(serverStatusSettingsLink(wsl, true)).toEqual({
    to: "/settings/connections",
    hash: "this-app",
  });
});
