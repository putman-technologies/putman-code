import { PersonId, ProviderInstanceId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  canActInThread,
  environmentPeopleOf,
  forkStartModelSelection,
  isOwnThread,
  mentionablePeople,
  mentionedPeople,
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
    expect(otherPersonBadge(joelene, empty, "")).toBeNull();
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
      badge: "AU",
    },
  ])("$viewer viewing a thread started by $startedBy", ({ view, startedBy, own, acts, badge }) => {
    expect(isOwnThread({ createdByPersonId: startedBy }, view)).toBe(own);
    expect(canActInThread({ createdByPersonId: startedBy }, view)).toBe(acts);
    expect(otherPersonBadge(startedBy, view, "Austin")?.initials ?? null).toBe(badge);
  });

  it("lets nobody but its starter act in a private thread, and the owner in a removed member's", () => {
    const owner = environmentPeopleOf({ revision: 3, people, privateThreads: true });
    expect(canActInThread({}, owner)).toBe(true);
    expect(canActInThread({ createdByPersonId: joelene }, owner)).toBe(false);
    expect(canActInThread({ createdByPersonId: sam }, owner)).toBe(true);
  });

  it("finds the people a message tags", () => {
    const ann = { personId: PersonId.make("person-ann"), name: "Ann Lee" };
    const bob = { personId: PersonId.make("person-bob"), name: "Ann Reyes" };
    const viewer = environmentPeopleOf({
      revision: 3,
      selfPersonId: joelene,
      people: [...people, ann, bob],
      privateThreads: true,
    });
    const mentionable = mentionablePeople(viewer, "Austin");
    expect(mentionable.map(({ name }) => name)).toEqual(["Austin", "Ann Lee", "Ann Reyes"]);
    const tagged = (text: string) => mentionedPeople(text, mentionable).map(({ name }) => name);
    expect(tagged("@austin, can you look? (@Ann Reyes too)")).toEqual(["Austin", "Ann Reyes"]);
    expect(tagged("Ask @Austin's advice.")).toEqual(["Austin"]);
    // Ambiguous first names, paths, addresses, longer words and code name nobody.
    expect(
      tagged("@Ann @austin/web @austin.ts me@austin.dev @Austinite `@Austin`\n```\n@Austin\n```"),
    ).toEqual([]);
    expect(mentionablePeople(joeleneView, "Austin")).toEqual([]);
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
