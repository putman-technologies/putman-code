import { PersonId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { environmentPeopleOf, isOwnThread, otherPersonBadge } from "./people.ts";

const joelene = PersonId.make("person-joelene");
const sam = PersonId.make("person-sam");
const people = [
  { personId: joelene, name: "Joelene Park" },
  { personId: sam, name: "Sam", removedAt: DateTime.makeUnsafe("2026-12-28T00:00:00.000Z") },
];
const ownerView = environmentPeopleOf({ revision: 3, people });
const joeleneView = environmentPeopleOf({ revision: 3, selfPersonId: joelene, people });

describe("people", () => {
  it("leaves an environment without people as it was", () => {
    const empty = environmentPeopleOf({ revision: 0, people: [] });
    expect(empty).toBeNull();
    expect(isOwnThread({ createdByPersonId: joelene }, empty)).toBe(true);
    expect(otherPersonBadge(joelene, empty)).toBeNull();
  });

  it.each([
    { viewer: "owner", view: ownerView, startedBy: undefined, own: true, badge: null },
    { viewer: "owner", view: ownerView, startedBy: joelene, own: false, badge: "JP" },
    // A removed member's threads still name them.
    { viewer: "owner", view: ownerView, startedBy: sam, own: false, badge: "SA" },
    { viewer: "member", view: joeleneView, startedBy: joelene, own: true, badge: null },
    { viewer: "member", view: joeleneView, startedBy: undefined, own: false, badge: "OW" },
  ])("$viewer viewing a thread started by $startedBy", ({ view, startedBy, own, badge }) => {
    expect(isOwnThread({ createdByPersonId: startedBy }, view)).toBe(own);
    expect(otherPersonBadge(startedBy, view)?.initials ?? null).toBe(badge);
  });
});
