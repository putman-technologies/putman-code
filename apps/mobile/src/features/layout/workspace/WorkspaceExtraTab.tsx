import type { ReactNode } from "react";
import type { PageTab } from "./navigation-tab-order";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { UsageRouteScreen } from "../../usage/UsageRouteScreen";
import { WorkflowsScreen } from "../../workflows/WorkflowsScreen";
import { LinearBoardRouteScreen } from "../../workspace-pages/LinearBoard";

/** A tab that is one page: Tasks, Usage or Workflows. */
export function WorkspaceExtraTab(props: {
  readonly tab: PageTab;
  readonly headerTrailing?: ReactNode;
}) {
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {props.tab === "tasks" ? (
        <LinearBoardRouteScreen workspace />
      ) : props.tab === "workflows" ? (
        <WorkflowsScreen />
      ) : (
        <UsageRouteScreen workspace headerTrailing={props.headerTrailing} />
      )}
    </>
  );
}
