import { PersonId, ProviderInstanceId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  canActInThread,
  environmentPeopleOf,
  forkStartModelSelection,
  isOwnThread,
  otherPersonBadge,
} from "./people.ts";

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
    { viewer: "owner", view: ownerView, startedBy: undefined, own: true, acts: true, badge: null },
    { viewer: "owner", view: ownerView, startedBy: joelene, own: false, acts: true, badge: "JP" },
    // A removed member's threads still name them.
    { viewer: "owner", view: ownerView, startedBy: sam, own: false, acts: true, badge: "SA" },
    { viewer: "member", view: joeleneView, startedBy: joelene, own: true, acts: true, badge: null },
    {
      viewer: "member",
      view: joeleneView,
      startedBy: undefined,
      own: false,
      acts: false,
      badge: "OW",
    },
  ])("$viewer viewing a thread started by $startedBy", ({ view, startedBy, own, acts, badge }) => {
    expect(isOwnThread({ createdByPersonId: startedBy }, view)).toBe(own);
    expect(canActInThread({ createdByPersonId: startedBy }, view)).toBe(acts);
    expect(otherPersonBadge(startedBy, view)?.initials ?? null).toBe(badge);
  });

  it("starts a side chat the server moved onto the forker's sign-ins on its own model", () => {
    const selection = (instanceId: string) => ({
      instanceId: ProviderInstanceId.make(instanceId),
      model: "gpt-5",
    });
    const source = { modelSelection: selection("codex") };
    const moved = { modelSelection: selection("codex-joelene") };
    expect(forkStartModelSelection(selection("codex"), source, moved)).toEqual(
      selection("codex-joelene"),
    );
    // A model the forker picked, or a fork that kept its source's instance, stays as chosen.
    expect(forkStartModelSelection(selection("claude-joelene"), source, moved)).toEqual(
      selection("claude-joelene"),
    );
    expect(forkStartModelSelection(selection("codex"), source, source)).toEqual(selection("codex"));
  });
});
