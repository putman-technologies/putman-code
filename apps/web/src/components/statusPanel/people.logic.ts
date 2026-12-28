import { activePeople, type EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import type { PersonId, ProjectId } from "@t3tools/contracts";

export interface ProjectPersonRow {
  readonly key: string;
  /** Absent for the owner when a member is looking: members are not told the owner's name. */
  readonly name: string | undefined;
  readonly role: "owner" | "member";
  readonly self: boolean;
}

/**
 * Who works in a project, the viewer first. The owner sees every member the project is shared
 * with; a member sees only the owner and themself, since other members' shares are not sent.
 */
export function projectPeopleRows(
  people: EnvironmentPeople,
  projectId: ProjectId,
): ReadonlyArray<ProjectPersonRow> {
  const self = people.selfPersonId;
  if (self === undefined) {
    return [
      { key: "owner", name: undefined, role: "owner", self: true },
      ...activePeople(people)
        .filter((person) => person.sharedProjectIds?.includes(projectId) === true)
        .map((person) => memberRow(person.personId, person.name, false)),
    ];
  }
  return [
    memberRow(self, people.byId.get(self)?.name, true),
    { key: "owner", name: undefined, role: "owner", self: false },
  ];
}

const memberRow = (
  personId: PersonId,
  name: string | undefined,
  self: boolean,
): ProjectPersonRow => ({ key: personId, name, role: "member", self });
