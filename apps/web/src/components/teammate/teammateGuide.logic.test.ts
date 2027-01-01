import type { EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import { EnvironmentId, PersonId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { teammateEnvironments, teammateGuideKey, unseenTeammateGuide } from "./teammateGuide.logic";

const owned = EnvironmentId.make("env-owned");
const putman01 = EnvironmentId.make("env-putman-01");
const putman02 = EnvironmentId.make("env-putman-02");
const joelene = PersonId.make("person-joelene");

const asOwner: EnvironmentPeople = {
  selfPersonId: undefined,
  byId: new Map(),
  privateThreads: false,
};
const asJoelene: EnvironmentPeople = {
  selfPersonId: joelene,
  byId: new Map(),
  privateThreads: false,
};

describe("teammate guide", () => {
  it("covers only the servers this app signs in to as a teammate", () => {
    const people = new Map([
      [owned, asOwner],
      [putman01, asJoelene],
    ]);
    expect(teammateEnvironments(people)).toEqual([{ environmentId: putman01, personId: joelene }]);
    expect(teammateEnvironments(new Map([[owned, asOwner]]))).toEqual([]);
  });

  it("shows once per server, so a second server gets its own walkthrough", () => {
    const people = new Map([
      [putman01, asJoelene],
      [putman02, asJoelene],
    ]);
    const first = unseenTeammateGuide(people, []);
    expect(first).toEqual({ environmentId: putman01, personId: joelene });
    const second = unseenTeammateGuide(people, [teammateGuideKey(first!)]);
    expect(second).toEqual({ environmentId: putman02, personId: joelene });
    expect(unseenTeammateGuide(people, [teammateGuideKey(first!), teammateGuideKey(second!)])).toBe(
      undefined,
    );
  });
});
