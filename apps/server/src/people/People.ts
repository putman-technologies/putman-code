import {
  MAX_TEAMMATES,
  PersonId,
  type PeopleDirectory,
  type PeopleMutation,
  type PersonSummary,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as PeopleRepository from "../persistence/People.ts";
import { canOperateThread, canSeeProject, canSeeThread, tagRoots } from "./visibility.ts";

export class PersonNotFoundError extends Schema.TaggedError<PersonNotFoundError>()(
  "PersonNotFoundError",
  { personId: Schema.String },
) {
  override get message(): string {
    return "The person is unknown or was removed.";
  }
}

export class ShareProjectNotFoundError extends Schema.TaggedError<ShareProjectNotFoundError>()(
  "ShareProjectNotFoundError",
  { projectId: Schema.String },
) {
  override get message(): string {
    return "The project to share is unknown or was deleted.";
  }
}

export class PeopleStorageError extends Schema.TaggedError<PeopleStorageError>()(
  "PeopleStorageError",
  {
    operation: Schema.Literals([
      "load",
      "generate-id",
      "add",
      "rename",
      "remove",
      "revoke-access",
      "share",
      "unshare",
      "tag",
      "untag",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} people.`;
  }
}

export class PeopleSchemaMissingError extends Schema.TaggedError<PeopleSchemaMissingError>()(
  "PeopleSchemaMissingError",
  { tables: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `The database lost the person column of ${this.tables.join(" and ")}, so members would sign in as the owner. Stoke will not start until a migration restores it.`;
  }
}

/** What a session may see: everything for the owner, only shared projects for a member. */
export type PersonAccess =
  | { readonly kind: "owner" }
  | {
      readonly kind: "member";
      readonly personId: PersonId;
      /** Empty for a person who is unknown or removed. */
      readonly sharedProjectIds: ReadonlySet<ProjectId>;
    };

/** What a member session sees right now: shared projects, and there its own threads and tagged ones. */
export interface MemberView {
  readonly personId: PersonId;
  /** Shared with the member and not deleted. */
  readonly projectIds: ReadonlySet<ProjectId>;
  /** Threads whose starter tagged the member. */
  readonly tagged: ReadonlySet<string>;
}

/** The owner sees every project, but a member's thread only once tagged in it. */
export interface OwnerView {
  readonly personId: undefined;
  /** Members still here. A removed member's threads fall to the owner, or nobody could reach them. */
  readonly members: ReadonlySet<PersonId>;
  readonly tagged: ReadonlySet<string>;
}

/** Whose threads are hidden from a viewer. Undefined, on a server with no people, hides none. */
export type ThreadView = MemberView | OwnerView | undefined;

/** Absent `createdByPersonId`: the owner's thread. */
export interface ThreadOwner {
  readonly projectId: ProjectId;
  readonly createdByPersonId?: PersonId | undefined;
  /** The thread whose tags cover this one: itself, or for a subagent the thread it works for. */
  readonly tagRootId?: string | undefined;
}

/** Someone a thread is shared with by a tag. Undefined: the owner. */
export type TagViewer = PersonId | undefined;

/** Ids a member's call names, each checked against what the member sees. */
export interface PersonTargets {
  /** Shared with the member. */
  readonly projects?: ReadonlyArray<string | undefined>;
  /** Exists in a shared project. */
  readonly threads?: ReadonlyArray<string | undefined>;
  /** Exists in a shared project and is the member's own. */
  readonly operates?: ReadonlyArray<string | undefined>;
  /** A thread the call makes: does not exist yet, or is the member's own. */
  readonly creates?: ReadonlyArray<string | undefined>;
}

export interface PeopleChange {
  readonly revision: number;
  /** Undefined: the owner, who is only ever tagged and untagged. */
  readonly personId: PersonId | undefined;
  readonly type: "added" | "renamed" | "removed" | "shared" | "unshared" | "tagged" | "untagged";
}

export class People extends Context.Service<
  People,
  {
    /** Everyone ever added, removed people included, as the owner sees them. */
    readonly list: Effect.Effect<ReadonlyArray<PersonSummary>>;
    /** This server had people before teammates became part of Stoke Plus, so adding stays free. */
    readonly freeTeammates: Effect.Effect<boolean>;
    /** A person who is still a member, as the owner sees them. */
    readonly active: (personId: PersonId) => Effect.Effect<Option.Option<PersonSummary>>;
    /** Owner sessions get email and shares; members get names only. */
    readonly directory: (viewer: PersonId | undefined) => Effect.Effect<PeopleDirectory>;
    /** The directory now, then again after every change. */
    readonly streamDirectory: (viewer: PersonId | undefined) => Stream.Stream<PeopleDirectory>;
    readonly accessFor: (personId: PersonId | undefined) => Effect.Effect<PersonAccess>;
    /** Shares intersected with live projects: a deleted project's share outlives it in the cache. */
    readonly memberView: (personId: PersonId) => Effect.Effect<MemberView>;
    /** Undefined on a server where nobody was ever added, at no cost. */
    readonly viewFor: (personId: PersonId | undefined) => Effect.Effect<ThreadView>;
    /** Threads that do not exist are left out. */
    readonly threadOwners: (
      threadIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyMap<string, ThreadOwner>>;
    /** The threads a person started that are not deleted. */
    readonly threadsOf: (
      personId: PersonId,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly projectId: ProjectId }>
    >;
    /** The ones of these threads the viewer sees; a thread that does not exist is not seen. */
    readonly visibleThreadIds: <Id extends string>(
      view: ThreadView,
      threadIds: ReadonlyArray<Id>,
    ) => Effect.Effect<ReadonlyArray<Id>>;
    /** Live threads the viewer does not see. Reads every other person's thread row. */
    readonly hiddenThreadIds: (view: ThreadView) => Effect.Effect<ReadonlySet<string>>;
    /** Who each thread was shared with, by thread id. */
    readonly tags: Effect.Effect<ReadonlyMap<ThreadId, ReadonlyArray<TagViewer>>>;
    readonly tag: (
      threadId: ThreadId,
      viewer: TagViewer,
    ) => Effect.Effect<void, PeopleStorageError>;
    readonly untag: (
      threadId: ThreadId,
      viewer: TagViewer,
    ) => Effect.Effect<void, PeopleStorageError>;
    /** The owner may name any project, and any thread not hidden from them. */
    readonly allows: (
      personId: PersonId | undefined,
      targets: PersonTargets,
    ) => Effect.Effect<boolean>;
    /** The viewer's view now, and each later change that can alter it (renames cannot). */
    readonly watchView: (personId: PersonId | undefined) => Effect.Effect<
      {
        readonly view: ThreadView;
        readonly changes: Stream.Stream<PeopleChange>;
      },
      never,
      Scope.Scope
    >;
    readonly changes: Stream.Stream<PeopleChange>;
    readonly add: (input: {
      readonly name: string;
      readonly email?: string;
    }) => Effect.Effect<PersonSummary, PeopleStorageError>;
    readonly rename: (input: {
      readonly personId: PersonId;
      readonly name: string;
    }) => Effect.Effect<PersonSummary, PersonNotFoundError | PeopleStorageError>;
    /** Keeps the row for attribution and ends every session and unused invite the person has. */
    readonly remove: (
      personId: PersonId,
    ) => Effect.Effect<PersonSummary, PersonNotFoundError | PeopleStorageError>;
    readonly share: (input: {
      readonly personId: PersonId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<
      PersonSummary,
      PersonNotFoundError | ShareProjectNotFoundError | PeopleStorageError
    >;
    readonly unshare: (input: {
      readonly personId: PersonId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<PersonSummary, PersonNotFoundError | PeopleStorageError>;
    readonly mutate: (
      mutation: PeopleMutation,
    ) => Effect.Effect<
      PersonSummary,
      PersonNotFoundError | ShareProjectNotFoundError | PeopleStorageError
    >;
  }
>()("t3/people/People") {}

interface PeopleState {
  readonly revision: number;
  readonly people: ReadonlyMap<PersonId, PeopleRepository.PersonRecord>;
  /** Members still present only. */
  readonly shares: ReadonlyMap<PersonId, ReadonlySet<ProjectId>>;
  /** The threads each viewer, a person's id or `OWNER_VIEWER`, is tagged in. */
  readonly tags: ReadonlyMap<string, ReadonlySet<ThreadId>>;
}

const OWNER_VIEWER = "owner";
const viewerKey = (viewer: TagViewer): string => viewer ?? OWNER_VIEWER;
const NO_TAGS: ReadonlySet<ThreadId> = new Set();

const OWNER_ACCESS = Effect.succeed<PersonAccess>({ kind: "owner" });
const NO_SHARES: ReadonlySet<ProjectId> = new Set();

const toSummary = (
  state: PeopleState,
  record: PeopleRepository.PersonRecord,
  ownerView: boolean,
): PersonSummary => ({
  personId: record.personId,
  name: record.name,
  ...(ownerView && record.email !== null ? { email: record.email } : {}),
  ...(ownerView ? { sharedProjectIds: [...(state.shares.get(record.personId) ?? NO_SHARES)] } : {}),
  ...(record.removedAt === null ? {} : { removedAt: record.removedAt }),
});

const withShare = (
  shares: PeopleState["shares"],
  personId: PersonId,
  update: (current: Set<ProjectId>) => void,
) => {
  const next = new Map(shares);
  const projectIds = new Set(shares.get(personId) ?? NO_SHARES);
  update(projectIds);
  next.set(personId, projectIds);
  return next;
};

const make = Effect.gen(function* () {
  const repository = yield* PeopleRepository.PeopleRepository;
  const sessions = yield* SessionStore.SessionStore;
  const pairingLinks = yield* PairingGrantStore.PairingGrantStore;
  const random = yield* SecureRandom.SecureRandom;

  const storage =
    (operation: PeopleStorageError["operation"]) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.mapError((cause) => new PeopleStorageError({ operation, cause })));

  const missing = yield* repository.tablesMissingPersonColumn.pipe(storage("load"));
  if (missing.length > 0) return yield* new PeopleSchemaMissingError({ tables: missing });

  const [records, shareRows, tagRows] = yield* Effect.all([
    repository.listPeople,
    repository.listShares,
    repository.listTags,
  ]).pipe(storage("load"));
  const freeTeammates = yield* repository.freeTeammates.pipe(storage("load"));
  const initialTags = new Map<string, Set<ThreadId>>();
  for (const { threadId, viewer } of tagRows) {
    initialTags.set(viewer, (initialTags.get(viewer) ?? new Set()).add(threadId));
  }
  const initialShares = new Map<PersonId, Set<ProjectId>>();
  for (const { personId, projectId } of shareRows) {
    const projectIds = initialShares.get(personId) ?? new Set<ProjectId>();
    projectIds.add(projectId);
    initialShares.set(personId, projectIds);
  }
  const stateRef = yield* Ref.make<PeopleState>({
    revision: 0,
    people: new Map(records.map((record) => [record.personId, record])),
    shares: initialShares,
    tags: initialTags,
  });
  const changesPubSub = yield* PubSub.unbounded<PeopleChange>();
  // One write at a time keeps the cache in the order the database applied them.
  const writeLock = yield* Semaphore.make(1);

  const commit = (
    personId: PersonId,
    type: PeopleChange["type"],
    update: (state: PeopleState) => Pick<PeopleState, "people" | "shares"> & Partial<PeopleState>,
  ) =>
    Ref.modify(stateRef, (state) => {
      const next = { ...state, ...update(state), revision: state.revision + 1 };
      const record = next.people.get(personId)!;
      return [[next.revision, toSummary(next, record, true)] as const, next];
    }).pipe(
      Effect.tap(([revision]) => PubSub.publish(changesPubSub, { revision, personId, type })),
      Effect.map(([, summary]) => summary),
    );

  const activeRecord = (state: PeopleState, personId: PersonId) => {
    const record = state.people.get(personId);
    return record !== undefined && record.removedAt === null ? record : undefined;
  };

  const requireActive = Effect.fnUntraced(function* (personId: PersonId) {
    const record = activeRecord(yield* Ref.get(stateRef), personId);
    if (record === undefined) return yield* new PersonNotFoundError({ personId });
    return record;
  });

  const list: People["Service"]["list"] = Ref.get(stateRef).pipe(
    Effect.map((state) =>
      [...state.people.values()].map((record) => toSummary(state, record, true)),
    ),
  );

  const active: People["Service"]["active"] = (personId) =>
    Ref.get(stateRef).pipe(
      Effect.map((state) =>
        Option.map(Option.fromUndefinedOr(activeRecord(state, personId)), (record) =>
          toSummary(state, record, true),
        ),
      ),
    );

  const directory: People["Service"]["directory"] = (viewer) =>
    Ref.get(stateRef).pipe(
      Effect.map((state): PeopleDirectory => ({
        revision: state.revision,
        ...(viewer === undefined ? {} : { selfPersonId: viewer }),
        people: [...state.people.values()].map((record) =>
          toSummary(state, record, viewer === undefined),
        ),
        privateThreads: true,
        ...(viewer === undefined
          ? { plan: { needsPass: !freeTeammates, limit: MAX_TEAMMATES } }
          : {}),
      })),
    );

  const changes = Stream.fromPubSub(changesPubSub);

  const streamDirectory: People["Service"]["streamDirectory"] = (viewer) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before the first read so a change between them is not lost.
        const subscription = yield* PubSub.subscribe(changesPubSub);
        const first = yield* directory(viewer);
        return Stream.concat(
          Stream.make(first),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) => change.revision > first.revision),
            Stream.mapEffect(() => directory(viewer)),
          ),
        );
      }),
    );

  const accessFor: People["Service"]["accessFor"] = (personId) =>
    personId === undefined
      ? OWNER_ACCESS
      : Ref.get(stateRef).pipe(
          Effect.map((state): PersonAccess => ({
            kind: "member",
            personId,
            sharedProjectIds:
              activeRecord(state, personId) === undefined
                ? NO_SHARES
                : (state.shares.get(personId) ?? NO_SHARES),
          })),
        );

  // A failed visibility read must not fall back to showing more, so it is a defect.
  const memberView: People["Service"]["memberView"] = Effect.fn("People.memberView")(
    function* (personId) {
      const access = yield* accessFor(personId);
      const shared = access.kind === "member" ? access.sharedProjectIds : NO_SHARES;
      const live = yield* repository.liveProjectIds([...shared]).pipe(Effect.orDie);
      const { tags } = yield* Ref.get(stateRef);
      return { personId, projectIds: new Set(live), tagged: tags.get(personId) ?? NO_TAGS };
    },
  );

  const ownerView = Ref.get(stateRef).pipe(
    Effect.map((state): OwnerView | undefined =>
      state.people.size === 0
        ? undefined
        : {
            personId: undefined,
            members: new Set(
              [...state.people.values()].flatMap((record) =>
                record.removedAt === null ? [record.personId] : [],
              ),
            ),
            tagged: state.tags.get(OWNER_VIEWER) ?? NO_TAGS,
          },
    ),
  );

  const viewFor: People["Service"]["viewFor"] = (personId) =>
    personId === undefined ? ownerView : memberView(personId);

  const toThreadOwner = (
    row: PeopleRepository.ThreadOwnerRecord,
    tagRootId: string,
  ): ThreadOwner => ({
    projectId: row.projectId,
    ...(row.createdByPersonId === null ? {} : { createdByPersonId: row.createdByPersonId }),
    tagRootId,
  });

  const threadOwners: People["Service"]["threadOwners"] = Effect.fn("People.threadOwners")(
    function* (threadIds) {
      const rows = new Map<string, PeopleRepository.ThreadOwnerRecord>();
      let wanted: ReadonlyArray<string> = [...new Set(threadIds)];
      // A subagent is covered by the tags of the thread it works for, however deep it is.
      while (wanted.length > 0) {
        const read = yield* repository.threadOwners(wanted).pipe(Effect.orDie);
        for (const row of read) rows.set(row.threadId, row);
        wanted = [
          ...new Set(
            read.flatMap(({ subagentOf }) =>
              subagentOf === null || rows.has(subagentOf) ? [] : [subagentOf],
            ),
          ),
        ];
      }
      const rootOf = tagRoots([...rows.values()]);
      return new Map(
        [...new Set(threadIds)].flatMap((threadId) => {
          const row = rows.get(threadId);
          return row === undefined ? [] : [[threadId, toThreadOwner(row, rootOf(threadId))]];
        }),
      );
    },
  );

  const visibleThreadIds: People["Service"]["visibleThreadIds"] = Effect.fn(
    "People.visibleThreadIds",
  )(function* (view, threadIds) {
    if (view === undefined) return threadIds;
    const owners = yield* threadOwners(threadIds);
    return threadIds.filter((threadId) => {
      const owner = owners.get(threadId);
      return owner !== undefined && canSeeThread(view, owner);
    });
  });

  const hiddenThreadIds: People["Service"]["hiddenThreadIds"] = Effect.fn("People.hiddenThreadIds")(
    function* (view) {
      if (view === undefined) return new Set<string>();
      const rows = yield* repository.threadsOfOthers(view.personId ?? null).pipe(Effect.orDie);
      const rootOf = tagRoots(rows);
      return new Set<string>(
        rows.flatMap((row) =>
          canSeeThread(view, toThreadOwner(row, rootOf(row.threadId))) ? [] : [row.threadId],
        ),
      );
    },
  );

  const tags: People["Service"]["tags"] = Ref.get(stateRef).pipe(
    Effect.map((state) => {
      const byThread = new Map<ThreadId, Array<TagViewer>>();
      for (const [viewer, threadIds] of state.tags) {
        for (const threadId of threadIds) {
          const viewers = byThread.get(threadId) ?? [];
          viewers.push(viewer === OWNER_VIEWER ? undefined : PersonId.make(viewer));
          byThread.set(threadId, viewers);
        }
      }
      return byThread;
    }),
  );

  const setTag = Effect.fnUntraced(function* (
    threadId: ThreadId,
    viewer: TagViewer,
    type: "tagged" | "untagged",
  ) {
    const key = viewerKey(viewer);
    yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const held = (yield* Ref.get(stateRef)).tags.get(key)?.has(threadId) === true;
        if (held === (type === "tagged")) return;
        yield* type === "tagged"
          ? repository
              .tag({ threadId, viewer: key, createdAt: yield* DateTime.now })
              .pipe(storage("tag"))
          : repository.untag({ threadId, viewer: key }).pipe(storage("untag"));
        const revision = yield* Ref.modify(stateRef, (state) => {
          const threadIds = new Set(state.tags.get(key));
          if (type === "tagged") threadIds.add(threadId);
          else threadIds.delete(threadId);
          const next = {
            ...state,
            revision: state.revision + 1,
            tags: new Map(state.tags).set(key, threadIds),
          };
          return [next.revision, next] as const;
        });
        yield* PubSub.publish(changesPubSub, { revision, personId: viewer, type });
      }),
    );
  });
  const tag: People["Service"]["tag"] = (threadId, viewer) => setTag(threadId, viewer, "tagged");
  const untag: People["Service"]["untag"] = (threadId, viewer) =>
    setTag(threadId, viewer, "untagged");

  const threadsOf: People["Service"]["threadsOf"] = (personId) =>
    repository.threadsCreatedBy(personId).pipe(
      Effect.orDie,
      Effect.map((rows) => rows.map(({ threadId, projectId }) => ({ threadId, projectId }))),
    );

  const allows: People["Service"]["allows"] = Effect.fn("People.allows")(
    function* (personId, targets) {
      const defined = (ids: ReadonlyArray<string | undefined> | undefined) =>
        (ids ?? []).filter((id) => id !== undefined);
      const view = yield* viewFor(personId);
      if (view === undefined) return true;
      if (!defined(targets.projects).every((id) => canSeeProject(view, id))) return false;
      const threads = defined(targets.threads);
      const operates = defined(targets.operates);
      const creates = defined(targets.creates);
      if (threads.length + operates.length + creates.length === 0) return true;
      const owners = yield* threadOwners([...threads, ...operates, ...creates]);
      const own = (owner: ThreadOwner) => canOperateThread(view, owner);
      return (
        threads.every((id) => {
          const owner = owners.get(id);
          // The owner's call for a missing thread gets the handler's own answer.
          return owner === undefined ? personId === undefined : canSeeThread(view, owner);
        }) &&
        operates.every((id) => {
          const owner = owners.get(id);
          return owner === undefined ? personId === undefined : own(owner);
        }) &&
        creates.every((id) => {
          const owner = owners.get(id);
          return owner === undefined || own(owner);
        })
      );
    },
  );

  const watchView: People["Service"]["watchView"] = Effect.fn("People.watchView")(
    function* (personId) {
      // Subscribe and read the revision before the view: a change in between is reported again.
      const subscription = yield* PubSub.subscribe(changesPubSub);
      const { revision } = yield* Ref.get(stateRef);
      const view = yield* viewFor(personId);
      return {
        view,
        changes: Stream.fromSubscription(subscription).pipe(
          Stream.filter(
            (change) =>
              change.revision > revision &&
              (change.personId === personId
                ? change.type !== "renamed"
                : personId === undefined && (change.type === "added" || change.type === "removed")),
          ),
        ),
      };
    },
  );

  const add: People["Service"]["add"] = Effect.fn("People.add")(function* (input) {
    const personId = PersonId.make(yield* random.uuidV4().pipe(storage("generate-id")));
    const createdAt = yield* DateTime.now;
    const record: PeopleRepository.PersonRecord = {
      personId,
      name: input.name,
      email: input.email ?? null,
      createdAt,
      removedAt: null,
    };
    return yield* writeLock.withPermits(1)(
      repository.insert(record).pipe(
        storage("add"),
        Effect.andThen(
          commit(personId, "added", (state) => ({
            people: new Map(state.people).set(personId, record),
            shares: state.shares,
          })),
        ),
      ),
    );
  });

  const rename: People["Service"]["rename"] = Effect.fn("People.rename")(function* (input) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const record = yield* requireActive(input.personId);
        if (!(yield* repository.rename(input).pipe(storage("rename")))) {
          return yield* new PersonNotFoundError({ personId: input.personId });
        }
        return yield* commit(input.personId, "renamed", (state) => ({
          people: new Map(state.people).set(input.personId, { ...record, name: input.name }),
          shares: state.shares,
        }));
      }),
    );
  });

  const remove: People["Service"]["remove"] = Effect.fn("People.remove")(function* (personId) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const record = yield* requireActive(personId);
        const removedAt = yield* DateTime.now;
        if (!(yield* repository.remove({ personId, removedAt }).pipe(storage("remove")))) {
          return yield* new PersonNotFoundError({ personId });
        }
        // Marked removed first: an invite or exchange that lands after these revocations reads
        // the person as removed and is refused.
        const summary = yield* commit(personId, "removed", (state) => {
          const shares = new Map(state.shares);
          shares.delete(personId);
          const tags = new Map(state.tags);
          tags.delete(personId);
          return {
            people: new Map(state.people).set(personId, { ...record, removedAt }),
            shares,
            tags,
          };
        });
        yield* Effect.all(
          [pairingLinks.revokeByPerson(personId), sessions.revokeByPerson(personId)],
          {
            discard: true,
          },
        ).pipe(storage("revoke-access"));
        return summary;
      }),
    );
  });

  const share: People["Service"]["share"] = Effect.fn("People.share")(function* (input) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireActive(input.personId);
        const createdAt = yield* DateTime.now;
        if (!(yield* repository.share({ ...input, createdAt }).pipe(storage("share")))) {
          return yield* new ShareProjectNotFoundError({ projectId: input.projectId });
        }
        return yield* commit(input.personId, "shared", (state) => ({
          people: state.people,
          shares: withShare(state.shares, input.personId, (ids) => ids.add(input.projectId)),
        }));
      }),
    );
  });

  const unshare: People["Service"]["unshare"] = Effect.fn("People.unshare")(function* (input) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireActive(input.personId);
        yield* repository.unshare(input).pipe(storage("unshare"));
        return yield* commit(input.personId, "unshared", (state) => ({
          people: state.people,
          shares: withShare(state.shares, input.personId, (ids) => ids.delete(input.projectId)),
        }));
      }),
    );
  });

  const mutate: People["Service"]["mutate"] = (mutation) => {
    switch (mutation.operation) {
      case "add":
        return add(mutation);
      case "rename":
        return rename(mutation);
      case "remove":
        return remove(mutation.personId);
      case "share":
        return share(mutation);
      case "unshare":
        return unshare(mutation);
    }
  };

  return People.of({
    list,
    freeTeammates: Effect.succeed(freeTeammates),
    active,
    directory,
    streamDirectory,
    accessFor,
    memberView,
    viewFor,
    threadOwners,
    threadsOf,
    visibleThreadIds,
    hiddenThreadIds,
    tags,
    tag,
    untag,
    allows,
    watchView,
    changes,
    add,
    rename,
    remove,
    share,
    unshare,
    mutate,
  });
});

export const layer = Layer.effect(People, make).pipe(Layer.provideMerge(PeopleRepository.layer));
