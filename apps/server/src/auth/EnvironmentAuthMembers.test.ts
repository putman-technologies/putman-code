import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeClientScopes,
  AuthMemberClientScopes,
  PersonId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as People from "../people/People.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-members-test-" })),
);

type AuthenticatedRequest = Parameters<
  EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
>[0];

const cookieRequest = (cookieName: string, sessionToken: string) =>
  ({ cookies: { [cookieName]: sessionToken }, headers: {} }) as unknown as AuthenticatedRequest;

const bearerRequest = (token: string) =>
  ({
    cookies: {},
    headers: { authorization: `Bearer ${token}` },
  }) as unknown as AuthenticatedRequest;

const requestMetadata = { deviceType: "mobile" as const, os: "iOS" };

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "EnvironmentAuth member sessions",
  (it) => {
    it.effect("signs an invited device in as the member, with member scopes only", () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const people = yield* People.People;
        const sam = yield* people.add({ name: "Sam" });

        // The owner's request for more is ignored: a member invite carries member scopes.
        const issuedAt = yield* DateTime.now;
        const invite = yield* auth.issueMemberPairingCredential({
          personId: sam.personId,
          scopes: AuthAdministrativeClientScopes,
        });
        expect(invite.label).toBe("Sam");
        const link = (yield* auth.listPairingLinks()).find((entry) => entry.id === invite.id);
        expect(link).toMatchObject({ personId: sam.personId, permissions: AuthMemberClientScopes });
        // Sent by message, so it outlives the five minutes an owner's own code gets.
        expect(DateTime.toEpochMillis(invite.expiresAt) - DateTime.toEpochMillis(issuedAt)).toBe(
          72 * 60 * 60 * 1000,
        );

        const key = makeDpopKey();
        const paired = yield* auth.exchangeBootstrapCredentialForAccessToken(
          invite.credential,
          undefined,
          requestMetadata,
          { proofKeyThumbprint: key.thumbprint },
        );
        const session = yield* sessions.verify(paired.access_token);
        expect(session.personId).toBe(sam.personId);
        expect(session.scopes).toEqual(AuthMemberClientScopes);

        yield* TestClock.adjust("2 hours");
        const renewed = yield* auth.renewAccessToken(
          paired.access_token,
          key.thumbprint,
          Effect.void,
        );
        const renewedSession = yield* sessions.verify(renewed.access_token);
        expect(renewedSession.sessionId).toBe(session.sessionId);
        expect(renewedSession.personId).toBe(sam.personId);

        const browserInvite = yield* auth.issueMemberPairingCredential({
          personId: sam.personId,
          label: "Sam's laptop",
        });
        expect(browserInvite.label).toBe("Sam's laptop");
        const browser = yield* auth.createBrowserSession(browserInvite.credential, {
          deviceType: "desktop",
        });
        const request = cookieRequest(sessions.cookieName, browser.sessionToken);
        expect(yield* auth.authenticateHttpRequest(request)).toMatchObject({
          personId: sam.personId,
          scopes: AuthMemberClientScopes,
        });
        expect(yield* auth.getSessionState(request)).toMatchObject({
          authenticated: true,
          personId: sam.personId,
        });
      }).pipe(Effect.provide(layerEnvironmentAuth)),
    );

    it.effect("keeps CLI and plain pairing sessions the owner's", () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const cli = yield* auth.issueSession({ label: "Owner" });
        const cliSession = yield* auth.authenticateHttpRequest(bearerRequest(cli.token));
        expect(cliSession).not.toHaveProperty("personId");
        expect(yield* auth.getSessionState(bearerRequest(cli.token))).not.toHaveProperty(
          "personId",
        );

        const pairing = yield* auth.issuePairingCredential({});
        const paired = yield* auth.exchangeBootstrapCredentialForAccessToken(
          pairing.credential,
          undefined,
          requestMetadata,
        );
        expect(yield* sessions.verify(paired.access_token)).not.toHaveProperty("personId");
      }).pipe(Effect.provide(layerEnvironmentAuth)),
    );

    it.effect("refuses invites for unknown or removed people and agent access", () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const people = yield* People.People;
        const refusal = (input: Parameters<typeof auth.issueMemberPairingCredential>[0]) =>
          auth.issueMemberPairingCredential(input).pipe(Effect.flip);

        expect(yield* refusal({ personId: PersonId.make("nobody") })).toMatchObject({
          _tag: "ServerAuthMemberInviteError",
          reason: "unknown_person",
        });
        const sam = yield* people.add({ name: "Sam" });
        expect(yield* refusal({ personId: sam.personId, access: "auto" })).toMatchObject({
          _tag: "ServerAuthMemberInviteError",
          reason: "agent_access",
        });
        yield* people.remove(sam.personId);
        expect(yield* refusal({ personId: sam.personId })).toMatchObject({
          _tag: "ServerAuthMemberInviteError",
          reason: "unknown_person",
        });
        expect(yield* auth.listPairingLinks()).toEqual([]);
      }).pipe(Effect.provide(layerEnvironmentAuth)),
    );

    it.effect("removing a member ends their sessions and unused invites", () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const people = yield* People.People;
        const sam = yield* people.add({ name: "Sam" });
        const ada = yield* people.add({ name: "Ada" });
        const used = yield* auth.issueMemberPairingCredential({ personId: sam.personId });
        const unused = yield* auth.issueMemberPairingCredential({ personId: sam.personId });
        const adaInvite = yield* auth.issueMemberPairingCredential({ personId: ada.personId });
        const browser = yield* auth.createBrowserSession(used.credential, requestMetadata);
        const request = cookieRequest(sessions.cookieName, browser.sessionToken);
        yield* auth.authenticateHttpRequest(request);

        const removed = yield* people.remove(sam.personId);
        expect(removed.removedAt).toBeDefined();

        expect(yield* auth.authenticateHttpRequest(request).pipe(Effect.flip)).toMatchObject({
          _tag: "ServerAuthInvalidCredentialError",
          credentialFailureReason: "session_revoked",
        });
        // Revoked in the store itself, not only refused by the person check.
        expect((yield* sessions.verify(browser.sessionToken).pipe(Effect.flip))._tag).toBe(
          "SessionTokenRevokedError",
        );
        const redeemed = yield* auth
          .createBrowserSession(unused.credential, requestMetadata)
          .pipe(Effect.flip);
        expect(redeemed._tag).toBe("ServerAuthInvalidCredentialError");
        expect((yield* auth.listPairingLinks()).map((link) => link.id)).toEqual([adaInvite.id]);
        expect((yield* people.list).map((person) => person.name)).toEqual(["Sam", "Ada"]);
      }).pipe(Effect.provide(layerEnvironmentAuth)),
    );

    it.effect("refuses a session for a member removed while it was issued", () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const people = yield* People.People;
        const sam = yield* people.add({ name: "Sam" });
        yield* people.remove(sam.personId);
        // As if the exchange wrote its row after the removal revoked Sam's sessions.
        const late = yield* sessions.issue({
          subject: "one-time-token",
          scopes: AuthMemberClientScopes,
          personId: sam.personId,
        });

        expect(
          yield* auth.authenticateHttpRequest(bearerRequest(late.token)).pipe(Effect.flip),
        ).toMatchObject({
          _tag: "ServerAuthInvalidCredentialError",
          credentialFailureReason: "session_revoked",
        });
      }).pipe(Effect.provide(layerEnvironmentAuth)),
    );
  },
);
