import * as Effect from "effect/Effect";

import * as ComputerControl from "../../../computer/ComputerControl.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ComputerToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ComputerToolkit, {
  computer_screenshot: McpToolAccess.controlsComputer(() =>
    Effect.gen(function* () {
      const computer = yield* ComputerControl.ComputerControl;
      return yield* computer.screenshot;
    }),
  ),
  // `environmentId` never reaches a handler here; `McpToolAccess` routes those calls away.
  computer_act: McpToolAccess.controlsComputer(({ environmentId: _here, ...action }) =>
    Effect.gen(function* () {
      const computer = yield* ComputerControl.ComputerControl;
      return yield* computer.act(action);
    }),
  ),
});
