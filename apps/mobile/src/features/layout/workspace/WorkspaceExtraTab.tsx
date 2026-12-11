import type { PageTab } from "./navigation-tab-order";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { UsageRouteScreen } from "../../usage/UsageRouteScreen";
import { BrainRouteScreen } from "../../workspace-pages/BrainRouteScreen";
import { LinearBoardRouteScreen } from "../../workspace-pages/LinearBoard";

/** A tab that is one page: Brain, Tasks or Usage. */
export function WorkspaceExtraTab(props: { readonly tab: PageTab }) {
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {props.tab === "brain" ? (
        <BrainRouteScreen workspace />
      ) : props.tab === "tasks" ? (
        <LinearBoardRouteScreen workspace />
      ) : (
        <UsageRouteScreen workspace />
      )}
    </>
  );
}
