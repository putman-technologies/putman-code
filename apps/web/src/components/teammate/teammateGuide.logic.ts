import type { EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import type { EnvironmentId, PersonId } from "@t3tools/contracts";

/** A server where this app signs in as one of the owner's teammates. */
export interface TeammateEnvironment {
  readonly environmentId: EnvironmentId;
  readonly personId: PersonId;
}

/** One guide per server and person: a teammate on two servers sees it once on each. */
export const teammateGuideKey = (teammate: TeammateEnvironment) =>
  `${teammate.environmentId} ${teammate.personId}`;

/** The servers this app signs in to as a teammate. The owner's own servers are left out. */
export function teammateEnvironments(
  people: ReadonlyMap<EnvironmentId, EnvironmentPeople>,
): ReadonlyArray<TeammateEnvironment> {
  return [...people].flatMap(([environmentId, environmentPeople]) =>
    environmentPeople.selfPersonId === undefined
      ? []
      : [{ environmentId, personId: environmentPeople.selfPersonId }],
  );
}

/** The first teammate server whose guide this app has not shown yet. */
export function unseenTeammateGuide(
  people: ReadonlyMap<EnvironmentId, EnvironmentPeople>,
  seen: ReadonlyArray<string>,
): TeammateEnvironment | undefined {
  return teammateEnvironments(people).find(
    (teammate) => !seen.includes(teammateGuideKey(teammate)),
  );
}
