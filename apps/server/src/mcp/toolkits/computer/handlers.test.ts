import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ComputerToolResult } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CloudComputer from "../../../computer/cloud/CloudComputer.ts";
import * as ComputerControl from "../../../computer/ComputerControl.ts";
import * as CommandReceiptStore from "../../../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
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

const screen = {
  screenshot: { mimeType: "image/jpeg" as const, data: "c2NyZWVu", width: 1238, height: 800 },
  frontmostApp: "Finder",
};

// The screens are the only stand-ins; access is checked by the real orchestration layers.
const layerScreen = Layer.merge(
  Layer.succeed(
    ComputerControl.ComputerControl,
    ComputerControl.ComputerControl.of({
      screenshot: () => Effect.succeed(screen),
      act: () => Effect.succeed(screen),
    }),
  ),
  Layer.succeed(
    CloudComputer.CloudComputer,
    CloudComputer.CloudComputer.of({
      screenshot: Effect.succeed(screen),
      act: () => Effect.succeed(screen),
    }),
  ),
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
        { name: "computer-control" },
        ProviderAdapterRegistry.layerFromAdapters([]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
);

/** A Mac whose screen control answers `screen`, linked from another environment with `access`. */
const linkMac = Effect.fn(function* (access: "approval-required" | "full-access") {
  const mac = descriptorOf("environment-mac", "Mac");
  const served = yield* servePeer(
    mac,
    McpHttpServer.layerComputerToolkit.pipe(Layer.provide(Layer.merge(layerScreen, layerThreads))),
  );
  const context = yield* Layer.build(
    layerLinkingEnvironment(descriptorOf("environment-vps", "VPS")),
  );
  yield* linkTo(Context.get(context, PeerLinks.PeerLinks), served, access);
  const client = Context.get(context, PeerMcpClient.PeerMcpClient);
  return (tool: "computer_screenshot" | "computer_act") =>
    client.call({
      environmentId: mac.environmentId,
      tool,
      arguments: tool === "computer_act" ? { action: "click", x: 10, y: 10 } : {},
      limits: { runtimeMode: "full-access", interactionMode: "default" },
      success: ComputerToolResult,
    });
});

it.effect("a linked Mac's screenshot arrives with its pixels", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const call = yield* linkMac("full-access");
      expect(yield* call("computer_screenshot")).toEqual(screen);
      expect(yield* call("computer_act")).toEqual(screen);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a link below full access may not control the Mac, and is told why", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const call = yield* linkMac("approval-required");
      for (const tool of ["computer_screenshot", "computer_act"] as const) {
        const refused = yield* Effect.flip(call(tool));
        expect(refused.message).toMatch(
          /approval-required access, which is below the full access needed to control this computer/,
        );
      }
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
