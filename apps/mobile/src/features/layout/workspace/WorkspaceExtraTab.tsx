import type { ReactNode } from "react";
import type { PageTab } from "./navigation-tab-order";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { UsageRouteScreen } from "../../usage/UsageRouteScreen";
import { WorkflowsScreen } from "../../workflows/WorkflowsScreen";
import { BrainRouteScreen } from "../../workspace-pages/BrainRouteScreen";
import { LinearBoardRouteScreen } from "../../workspace-pages/LinearBoard";

/** A tab that is one page: Brain, Tasks, Usage or Workflows. */
export function WorkspaceExtraTab(props: {
  readonly tab: PageTab;
  readonly headerTrailing?: ReactNode;
}) {
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {props.tab === "brain" ? (
        <BrainRouteScreen workspace />
      ) : props.tab === "tasks" ? (
        <LinearBoardRouteScreen workspace />
      ) : props.tab === "workflows" ? (
        <WorkflowsScreen />
      ) : (
        <UsageRouteScreen workspace headerTrailing={props.headerTrailing} />
      )}
    </>
  );
}
