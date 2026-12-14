import {
  AuthStandardClientScopes,
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_VERSION,
  type AdvertisedEndpoint,
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { AuthorizedClientsHeaderAction, PairingClientsList } from "./AuthorizedClientsSettings";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
  policies: new Map<string, unknown>(),
  createPairingCredential: vi.fn(),
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => state.primaryEnvironmentId) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() =>
    new Map(
      [...state.policies].map(([environmentId, managedPolicy]) => [
        environmentId,
        { managedPolicy },
      ]),
    )) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.createPairingCredential) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
}));

const remoteClientsOff: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { clients: ["desktop"] },
};

function setup(policies: ReadonlyArray<readonly [EnvironmentId, ManagedPolicySummary]>) {
  state.primaryEnvironmentId = localId;
  state.policies = new Map(policies);
}

const renderHeader = (environmentId: EnvironmentId) =>
  render(
    <AuthorizedClientsHeaderAction
      environmentId={environmentId}
      onPairingLinkCreated={() => {}}
      clientSessions={null}
      isRevokingOtherClients={false}
      onRevokeOtherClients={() => {}}
      delegatableScopes={[]}
    />,
  );

describe("AuthorizedClientsHeaderAction", () => {
  const denial = managedCapabilityDenial(remoteClientsOff, "remoteClients")!;

  it("follows the selected service's policy, not the primary's", async () => {
    setup([[serviceId, remoteClientsOff]]);
    await using screen = await renderHeader(serviceId);

    await expect.element(screen.getByRole("group", { name: denial })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeDisabled();
  });

  it("creates the link when Enter is pressed in the client label field", async () => {
    setup([]);
    state.createPairingCredential.mockReset();
    state.createPairingCredential.mockReturnValue(new Promise(() => {}));
    await using screen = await render(
      <AuthorizedClientsHeaderAction
        environmentId={localId}
        onPairingLinkCreated={() => {}}
        clientSessions={null}
        isRevokingOtherClients={false}
        onRevokeOtherClients={() => {}}
        delegatableScopes={[...AuthStandardClientScopes]}
      />,
    );
    await screen.getByRole("button", { name: "Create link" }).click();
    const label = screen.getByPlaceholder("e.g. Living room iPad");
    await expect.element(label).toHaveFocus();
    await userEvent.keyboard("iPad{Enter}");

    await vi.waitFor(() => expect(state.createPairingCredential).toHaveBeenCalledTimes(1));
    expect(state.createPairingCredential).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ label: "iPad" }) }),
    );
  });
});

describe("PairingClientsList", () => {
  const pairingLink = {
    id: "link-1",
    scopes: [...AuthStandardClientScopes],
    subject: "subject",
    createdAt: "2026-01-01T00:00:00.000Z",
    // Far enough out that the row never expires mid-test.
    expiresAt: "2999-01-01T00:00:00.000Z",
  };

  const renderList = (options: { endpointUrl: string | null; shareOpen: boolean }) =>
    render(
      <PairingClientsList
        servedByEnvironment={false}
        remoteEnvironmentId={null}
        endpointUrl={options.endpointUrl}
        endpoints={[]}
        defaultEndpointKey={null}
        isLoading={false}
        pairingLinks={[pairingLink]}
        createdPairingCredentials={new Map([[pairingLink.id, "PAIRCODE"]])}
        sharedPairingLinkId={options.shareOpen ? pairingLink.id : null}
        clientSessions={[]}
        revokingPairingLinkId={null}
        revokingClientSessionId={null}
        onRevokePairingLink={() => {}}
        onRevokeClientSession={() => {}}
        canRevoke
      />,
    );

  it("confirms a copied pairing code on the button", async () => {
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderList({ endpointUrl: null, shareOpen: false });

    await screen.getByRole("button", { name: "Copy code" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(write).toHaveBeenCalledWith("PAIRCODE");
  });

  it("confirms only the button whose value was copied", async () => {
    using _write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderList({
      endpointUrl: "http://192.168.1.5:3773",
      shareOpen: true,
    });

    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy code only" })).toBeVisible();
  });
});

const serverAddress = "https://vps.example.ts.net";
const invitation = {
  id: "invite",
  subject: "phone",
  scopes: [],
  createdAt: "2025-01-01T00:00:00Z",
  expiresAt: "2099-01-01T00:00:00Z",
};
const pairingUrl = serverAddress + "/pair#token=fixture-token";

const renderRemoteInvitation = (endpoints: AdvertisedEndpoint[]) =>
  render(
    <PairingClientsList
      servedByEnvironment={false}
      remoteEnvironmentId={serviceId}
      endpointUrl={null}
      defaultEndpointKey={null}
      endpoints={endpoints}
      isLoading={false}
      pairingLinks={[invitation]}
      sharedPairingLinkId={invitation.id}
      createdPairingCredentials={new Map([[invitation.id, "fixture-token"]])}
      clientSessions={[]}
      revokingPairingLinkId={null}
      revokingClientSessionId={null}
      onRevokePairingLink={() => {}}
      onRevokeClientSession={() => {}}
      canRevoke={true}
    />,
  );

describe("VPS pairing QR", () => {
  it("opens the new invitation with the VPS pairing URL and QR", async () => {
    const endpoint = createAdvertisedEndpoint({
      id: serverAddress,
      label: "VPS",
      provider: { id: "remote", label: "VPS", kind: "core", isAddon: false },
      httpBaseUrl: serverAddress,
      source: "server",
      reachability: "private-network",
    });
    await using screen = await renderRemoteInvitation([endpoint]);
    await expect.element(screen.getByRole("img", { name: /Pairing link/ })).toBeVisible();
    await expect.element(screen.getByText(pairingUrl, { exact: true })).toBeVisible();
  });

  it("verifies an SSH-only environment's address before building a QR", async () => {
    let reportedId = "other";
    const fetchDescriptor = vi.fn<typeof fetch>(async () =>
      Response.json({
        environmentId: reportedId,
        label: "Test VPS",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "1.0.0",
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
        capabilities: { repositoryIdentity: true },
      }),
    );
    // The app polls for its own primary environment from import; leave those requests alone so
    // only the address check reaches the stub.
    const realFetch = globalThis.fetch;
    const routedFetch: typeof fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      return url.origin === serverAddress ? fetchDescriptor(input, init) : realFetch(input, init);
    };
    using _fetch = stubGlobal("fetch", routedFetch);
    await using screen = await renderRemoteInvitation([]);
    const qr = screen.getByRole("img", { name: /Pairing link/ });
    expect(qr.query()).toBeNull();
    await screen.getByRole("textbox").fill(serverAddress);
    await screen.getByRole("button", { name: "Show QR code" }).click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(qr.query()).toBeNull();
    reportedId = serviceId;
    await screen.getByRole("button", { name: "Show QR code" }).click();
    await expect.element(qr).toBeVisible();
    await expect.element(screen.getByText(pairingUrl, { exact: true })).toBeVisible();
    expect(fetchDescriptor).toHaveBeenCalledTimes(2);
    for (const [input, init] of fetchDescriptor.mock.calls) {
      expect(input instanceof Request ? input.url : String(input)).toBe(
        serverAddress + "/.well-known/t3/environment",
      );
      expect(init?.credentials).toBe("omit");
    }
  });
});
