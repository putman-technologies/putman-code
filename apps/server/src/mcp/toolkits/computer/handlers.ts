import { ComputerToolError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CloudComputer from "../../../computer/cloud/CloudComputer.ts";
import * as ComputerControl from "../../../computer/ComputerControl.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ComputerToolkit } from "./tools.ts";

const macOnlyApp = new ComputerToolError({
  code: "invalid_action",
  reason:
    "app is for the Mac's background mode. The cloud computer has one desktop: leave app out, or use computer: mac.",
});

// `environmentId` never reaches a handler here; `McpToolAccess` routes those calls away.
export const layer = McpToolAccess.toLayer(ComputerToolkit, {
  computer_screenshot: McpToolAccess.controlsComputer(({ environmentId: _here, computer, app }) =>
    Effect.gen(function* () {
      if (computer === "cloud") {
        if (app !== undefined) return yield* macOnlyApp;
        return yield* (yield* CloudComputer.CloudComputer).screenshot;
      }
      return yield* (yield* ComputerControl.ComputerControl).screenshot({ app });
    }),
  ),
  computer_act: McpToolAccess.controlsComputer(
    ({ environmentId: _here, computer, app, ...action }) =>
      Effect.gen(function* () {
        if (computer === "cloud") {
          if (app !== undefined) return yield* macOnlyApp;
          return yield* (yield* CloudComputer.CloudComputer).act(action);
        }
        return yield* (yield* ComputerControl.ComputerControl).act(action, { app });
      }),
  ),
});
