import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { describe, expect, it } from "vite-plus/test";

import {
  AuthClientSession,
  AuthCreatePairingCredentialInput,
  AuthMemberClientScopes,
  AuthPairingLink,
  AuthSessionState,
  AuthStandardClientScopes,
} from "./auth.ts";
import { OrchestrationV2ConversationMessage } from "./orchestrationV2.ts";
import { PeopleDirectory, PeopleMutation } from "./people.ts";
import { ProviderInstanceConfig } from "./providerInstance.ts";

const decodeJson = <S extends Schema.Codec<unknown, unknown>>(schema: S) =>
  Schema.decodeUnknownSync(Schema.toCodecJson(schema));
const decodeDirectory = decodeJson(PeopleDirectory);
const decodeMutation = Schema.decodeUnknownSync(PeopleMutation);
const decodeInput = Schema.decodeUnknownSync(AuthCreatePairingCredentialInput);

const descriptor = {
  policy: "remote-reachable",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "session",
};

const clientSession = {
  sessionId: "session-1",
  subject: "one-time-token",
  scopes: ["orchestration:read"],
  method: "browser-session-cookie",
  client: { deviceType: "desktop" },
  issuedAt: "2026-12-28T00:00:00.000Z",
  expiresAt: "2026-12-29T00:00:00.000Z",
  lastConnectedAt: null,
  connected: true,
  current: false,
};

const pairingLink = {
  id: "link-1",
  scopes: ["orchestration:read"],
  subject: "one-time-token",
  createdAt: "2026-12-28T00:00:00.000Z",
  expiresAt: "2026-12-28T00:05:00.000Z",
};

const conversationMessage = {
  createdBy: "user",
  creationSource: "web",
  id: "message-1",
  threadId: "thread-1",
  runId: null,
  nodeId: null,
  role: "user",
  text: "hello",
  attachments: [],
  streaming: false,
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
};

// Each row is a record older and newer peers exchange: the newer one adds the person field,
// the older one predates it.
const personFieldCases = [
  {
    label: "session state",
    decode: decodeJson(AuthSessionState),
    decodeOld: decodeJson(AuthSessionState.mapFields(Struct.omit(["personId"]))),
    field: "personId",
    value: { authenticated: true, auth: descriptor, sessionId: "session-1" },
  },
  {
    label: "client session",
    decode: decodeJson(AuthClientSession),
    decodeOld: decodeJson(AuthClientSession.mapFields(Struct.omit(["personId"]))),
    field: "personId",
    value: clientSession,
  },
  {
    label: "pairing link",
    decode: decodeJson(AuthPairingLink),
    decodeOld: decodeJson(AuthPairingLink.mapFields(Struct.omit(["personId"]))),
    field: "personId",
    value: pairingLink,
  },
  {
    label: "provider instance",
    decode: decodeJson(ProviderInstanceConfig),
    decodeOld: decodeJson(ProviderInstanceConfig.mapFields(Struct.omit(["personId"]))),
    field: "personId",
    value: { driver: "codex" },
  },
  {
    label: "conversation message",
    decode: decodeJson(OrchestrationV2ConversationMessage),
    decodeOld: decodeJson(
      OrchestrationV2ConversationMessage.mapFields(Struct.omit(["senderPersonId"])),
    ),
    field: "senderPersonId",
    value: conversationMessage,
  },
] as const;

describe("person fields on shared records", () => {
  it.each(personFieldCases)("decodes a $label from an older peer as the owner's", (row) => {
    expect(row.decode(row.value)).not.toHaveProperty(row.field);
  });

  it.each(personFieldCases)("keeps the person on a $label from a newer peer", (row) => {
    expect(row.decode({ ...row.value, [row.field]: "person-1" })).toMatchObject({
      [row.field]: "person-1",
    });
  });

  it.each(personFieldCases)("lets an older peer decode a $label naming a person", (row) => {
    expect(() => row.decodeOld({ ...row.value, [row.field]: "person-1" })).not.toThrow();
  });
});

describe("member invites", () => {
  it("keeps the person on a pairing request", () => {
    expect(decodeInput({ personId: "person-1", label: "Sam's laptop" })).toEqual({
      personId: "person-1",
      label: "Sam's laptop",
    });
  });

  it("decodes a pairing request from an older client as the owner's", () => {
    expect(decodeInput({ scopes: ["orchestration:read"] })).not.toHaveProperty("personId");
  });

  it("refuses a peer link that names a person instead of dropping the person", () => {
    expect(() =>
      decodeInput({ access: "auto", purpose: "peer-link", personId: "person-1" }),
    ).toThrow();
    expect(decodeInput({ access: "auto", purpose: "peer-link" })).toEqual({
      access: "auto",
      purpose: "peer-link",
    });
  });

  it("grants members device access without owner-only scopes", () => {
    for (const scope of AuthMemberClientScopes) {
      expect(AuthStandardClientScopes).toContain(scope);
    }
    expect(AuthMemberClientScopes).not.toContain("access:write");
    expect(AuthMemberClientScopes).not.toContain("settings:write");
    expect(AuthMemberClientScopes).not.toContain("providers:manage");
    expect(AuthMemberClientScopes).not.toContain("diagnostics:read");
  });
});

describe("people directory", () => {
  it("decodes a member's view, which carries no email or shares", () => {
    const directory = decodeDirectory({
      revision: 2,
      selfPersonId: "person-1",
      people: [
        { personId: "person-1", name: "Sam" },
        { personId: "person-2", name: "Ada", removedAt: "2026-12-28T00:00:00.000Z" },
      ],
    });
    expect(directory.people[0]).toEqual({ personId: "person-1", name: "Sam" });
    expect(directory.people[1]?.removedAt).toBeDefined();
  });

  it.each([
    { operation: "add", name: "Sam" },
    { operation: "add", name: "Sam", email: "sam@example.com" },
    { operation: "rename", personId: "person-1", name: "Samantha" },
    { operation: "remove", personId: "person-1" },
    { operation: "share", personId: "person-1", projectId: "project-1" },
    { operation: "unshare", personId: "person-1", projectId: "project-1" },
  ])("decodes the $operation mutation", (mutation) => {
    expect(decodeMutation(mutation)).toEqual(mutation);
  });

  it.each([
    { label: "a blank name", mutation: { operation: "add", name: "   " } },
    { label: "an over-long name", mutation: { operation: "add", name: "x".repeat(81) } },
    { label: "a malformed email", mutation: { operation: "add", name: "Sam", email: "sam" } },
  ])("rejects $label", ({ mutation }) => {
    expect(() => decodeMutation(mutation)).toThrow();
  });
});
