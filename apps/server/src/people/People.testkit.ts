import type { PersonId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type * as People from "./People.ts";
import { canSeeThread } from "./visibility.ts";

/**
 * What People answers about visibility, for tests of its readers. Without `members` nobody was ever
 * added, so the owner sees everything.
 */
export const peopleReads = (
  input: {
    readonly shared?: ReadonlyArray<ProjectId>;
    readonly members?: ReadonlyArray<PersonId>;
    readonly tagged?: ReadonlyArray<ThreadId>;
    readonly threads?: ReadonlyMap<string, People.ThreadOwner>;
  } = {},
) => {
  const tagged = new Set<string>(input.tagged);
  const memberView = (personId: PersonId): People.MemberView => ({
    personId,
    projectIds: new Set(input.shared),
    tagged,
  });
  const view = (personId: PersonId | undefined): People.ThreadView =>
    personId !== undefined
      ? memberView(personId)
      : input.members === undefined
        ? undefined
        : { personId, members: new Set(input.members), tagged };
  const owners = (threadIds: Iterable<string>) =>
    new Map(
      [...threadIds].flatMap((id) => {
        const thread = input.threads?.get(id);
        return thread === undefined ? [] : [[id, { tagRootId: id, ...thread }] as const];
      }),
    );
  const sees = (viewer: People.ThreadView, threadId: string) => {
    const owner = owners([threadId]).get(threadId);
    return viewer === undefined || (owner !== undefined && canSeeThread(viewer, owner));
  };
  return {
    accessFor: (personId) =>
      Effect.succeed(
        personId === undefined
          ? { kind: "owner" as const }
          : { kind: "member" as const, personId, sharedProjectIds: new Set(input.shared) },
      ),
    memberView: (personId) => Effect.succeed(memberView(personId)),
    viewFor: (personId) => Effect.succeed(view(personId)),
    watchView: (personId) => Effect.succeed({ view: view(personId), changes: Stream.never }),
    threadOwners: (threadIds) => Effect.succeed(owners(threadIds)),
    visibleThreadIds: (viewer, threadIds) =>
      Effect.succeed(threadIds.filter((threadId) => sees(viewer, threadId))),
    hiddenThreadIds: (viewer) =>
      Effect.succeed(
        new Set([...(input.threads?.keys() ?? [])].filter((threadId) => !sees(viewer, threadId))),
      ),
  } satisfies Partial<People.People["Service"]>;
};
