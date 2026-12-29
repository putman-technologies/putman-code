import { useAtomValue } from "@effect/atom-react";
import { createShipEnvironmentAtoms, offersShip } from "@t3tools/client-runtime/state/ship";
import { type EnvironmentId, type ShipEvent, shipEventsForThread } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "./presentation";

export const shipEnvironment = createShipEnvironmentAtoms(connectionAtomRuntime);

const NO_EVENTS: ReadonlyArray<ShipEvent> = [];

/** An environment's merge and deploy events, oldest first. */
const environmentShipAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<ShipEvent> => {
    if (!offersShip(get(environmentPresentations.serverConfigsAtom).get(environmentId))) {
      return NO_EVENTS;
    }
    const result = get(shipEnvironment.events({ environmentId, input: {} }));
    return AsyncResult.isSuccess(result) ? result.value.events : NO_EVENTS;
  }).pipe(Atom.withLabel(`ship:events:${environmentId}`)),
);

/** The thread's merges and deploys, oldest first. */
export function useThreadShipEvents(
  environmentId: EnvironmentId,
  threadId: string,
): ReadonlyArray<ShipEvent> {
  const events = useAtomValue(environmentShipAtom(environmentId));
  const forThread = shipEventsForThread(events, threadId);
  return forThread.length === 0 ? NO_EVENTS : forThread;
}

/** Whether the server has Merge and Deploy on chats. */
export function useOffersShip(environmentId: EnvironmentId): boolean {
  return useAtomValue(environmentPresentations.serverConfigsAtom, (configs) =>
    offersShip(configs.get(environmentId)),
  );
}
