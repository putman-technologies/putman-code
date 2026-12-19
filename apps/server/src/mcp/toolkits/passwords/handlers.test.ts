import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  PasswordGetResult,
  PasswordSearchResult,
  PasswordToolError,
  ProviderInstanceId,
  SecretRef,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as PasswordVault from "../../../passwords/PasswordVault.ts";
import * as CommandReceiptStore from "../../../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as PeerMcpClient from "../../../peer/PeerMcpClient.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../../../peer/PeerLinks.testkit.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as PasswordsHandlers from "./handlers.ts";
import { PasswordsToolkit } from "./tools.ts";

const item = {
  id: "i-github",
  title: "GitHub",
  category: "LOGIN",
  vault: { id: "v-personal", name: "Personal" },
  detail: "austin",
  urls: ["https://github.com"],
};
const field = { id: "password", label: "password", type: "CONCEALED" };

// The Mac's 1Password is the only stand-in; access is checked by the real orchestration layers.
const layerVault = Layer.succeed(
  PasswordVault.PasswordVault,
  PasswordVault.PasswordVault.of({
    search: () => Effect.succeed({ items: [item], total: 1, vaults: [], signIn: "app" }),
    read: () => Effect.succeed({ item, field, fields: [field], value: "hunter2" }),
    save: () => Effect.succeed({ item, created: true }),
    readSecretFile: () => Effect.succeed("from-file"),
  }),
);
// A peer call has no thread here, so nothing may be delivered to a file or ref on the Mac.
const layerNoSecretStore = Layer.succeed(
  SecretRequests.SecretRequests,
  SecretRequests.SecretRequests.of({
    answer: () => Effect.die("unused"),
    savedRef: () => Effect.die("unused"),
    consume: () => Effect.die("unused"),
    saveToFile: () => Effect.die("unused"),
    issueRef: () => Effect.die("a linked call must not issue a ref on the Mac"),
    savePasted: () => Effect.die("a linked call must not write a file on the Mac"),
  }),
);
const layerDatabase = SqlitePersistence.layerMemory;
const layerThreads = ThreadManagementService.layer.pipe(
  Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  Layer.provide(
    Layer.mergeAll(
      layerDatabase,
      ServerSettings.layerTest(),
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "passwords" },
        ProviderAdapterRegistry.layerFromAdapters([]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
);

/** A Mac whose 1Password answers with `item`, linked from another environment with `access`. */
const linkMac = Effect.fn(function* (access: "approval-required" | "full-access") {
  const mac = descriptorOf("environment-mac", "Mac");
  const served = yield* servePeer(
    mac,
    McpHttpServer.layerPasswordsToolkit.pipe(
      Layer.provide(Layer.mergeAll(layerVault, layerNoSecretStore, layerThreads)),
    ),
  );
  const context = yield* Layer.build(
    layerLinkingEnvironment(descriptorOf("environment-vps", "VPS")),
  );
  yield* linkTo(Context.get(context, PeerLinks.PeerLinks), served, access);
  const client = Context.get(context, PeerMcpClient.PeerMcpClient);
  return <S extends typeof PasswordGetResult | typeof PasswordSearchResult>(
    tool: string,
    args: Record<string, unknown>,
    success: S,
  ) =>
    client.call({
      environmentId: mac.environmentId,
      tool,
      arguments: args,
      limits: { runtimeMode: "full-access", interactionMode: "default" },
      success,
    });
});

it.effect("a linked Mac sends a read value back for the calling machine to deliver", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const call = yield* linkMac("full-access");
      expect(yield* call("password_search", { query: "git" }, PasswordSearchResult)).toEqual({
        items: [item],
        total: 1,
        vaults: [],
        signIn: "app",
      });
      // Even asked for a file, the Mac writes nothing: the value goes back over the link.
      expect(
        yield* call("password_get", { item: "GitHub", delivery: "file" }, PasswordGetResult),
      ).toEqual({ item, field, fields: [field], value: "hunter2" });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a link below full access may not use the Mac's passwords, and is told why", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const call = yield* linkMac("approval-required");
      for (const [tool, args] of [
        ["password_search", { query: "git" }],
        ["password_get", { item: "GitHub" }],
      ] as const) {
        const refused = yield* Effect.flip(call(tool, args, PasswordGetResult));
        expect(refused.message).toMatch(
          /approval-required access, which is below the full access needed to use this machine's passwords/,
        );
      }
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a failed save keeps a spent secretRef's value under a new ref to retry with", () => {
  const threadId = ThreadId.make("thread:passwords");
  const issued: Array<string> = [];
  return Effect.gen(function* () {
    const toolkit = yield* PasswordsToolkit;
    const failed = yield* toolkit
      .handle("password_save", {
        title: "Stripe",
        category: "login",
        secretRef: SecretRef.make("secret-ref:typed"),
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);
    expect(failed.message).toBe(
      "Pass `vault`: this service account can use Personal, Work. The value is kept as secretRef `secret-ref:kept` for 24 hours: retry with it.",
    );
    expect(issued).toEqual(["typed-secret"]);
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(PasswordsHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:passwords"),
              requestNamespace: "provider:passwords",
              thread: {
                threadId,
                providerSessionId: "provider:passwords",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
            liveThreadsLayer,
            Layer.succeed(
              PasswordVault.PasswordVault,
              PasswordVault.PasswordVault.of({
                search: () => Effect.die("unused"),
                read: () => Effect.die("unused"),
                save: () =>
                  Effect.fail(
                    new PasswordToolError({
                      code: "vault_required",
                      reason: "Pass `vault`: this service account can use Personal, Work.",
                    }),
                  ),
                readSecretFile: () => Effect.die("unused"),
              }),
            ),
            Layer.succeed(
              SecretRequests.SecretRequests,
              SecretRequests.SecretRequests.of({
                answer: () => Effect.die("unused"),
                savedRef: () => Effect.die("unused"),
                consume: ({ ref }) =>
                  ref === "secret-ref:typed"
                    ? Effect.succeed("typed-secret")
                    : Effect.die("unexpected secretRef"),
                saveToFile: () => Effect.die("unused"),
                issueRef: ({ value }) =>
                  Effect.sync(() => {
                    issued.push(value);
                    return SecretRef.make("secret-ref:kept");
                  }),
                savePasted: () => Effect.die("unused"),
              }),
            ),
          ),
        ),
      ),
    ),
  );
});
