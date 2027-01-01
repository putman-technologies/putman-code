import type { EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import { PersonId, ProjectId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { projectPeopleRows } from "./people.logic";

const project = ProjectId.make("project-1");
const other = ProjectId.make("project-2");
const joelene = PersonId.make("person-joelene");
const sam = PersonId.make("person-sam");
const gone = PersonId.make("person-gone");

describe("projectPeopleRows", () => {
  it("shows the owner the members the project is shared with", () => {
    const people: EnvironmentPeople = {
      selfPersonId: undefined,
      privateThreads: false,
      byId: new Map([
        [joelene, { personId: joelene, name: "Joelene", sharedProjectIds: [project] }],
        [sam, { personId: sam, name: "Sam", sharedProjectIds: [other] }],
        [
          gone,
          {
            personId: gone,
            name: "Gone",
            sharedProjectIds: [project],
            removedAt: DateTime.makeUnsafe(0),
          },
        ],
      ]),
    };
    expect(projectPeopleRows(people, project)).toEqual([
      { key: "owner", name: undefined, role: "owner", self: true },
      { key: joelene, name: "Joelene", role: "member", self: false },
    ]);
  });

  it("shows a member themself and the owner, unnamed", () => {
    const people: EnvironmentPeople = {
      selfPersonId: joelene,
      privateThreads: false,
      byId: new Map([[joelene, { personId: joelene, name: "Joelene" }]]),
    };
    expect(projectPeopleRows(people, project)).toEqual([
      { key: joelene, name: "Joelene", role: "member", self: true },
      { key: "owner", name: undefined, role: "owner", self: false },
    ]);
  });
});
