import {
  type HelpEntries,
  type HelpEntry,
  HelpError,
  type HelpEntryVia,
  type HelpPerson,
  type HelpPost,
  type HelpUntag,
  helpThreadState,
  type PersonId,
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
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as People from "../people/People.ts";
import * as HelpEntriesRepository from "../persistence/HelpEntries.ts";
import * as DirectPush from "../push/DirectPush.ts";
import { helpAlert } from "../push/pushAlerts.ts";
import { ServerSettingsService } from "../serverSettings.ts";

/**
 * Help requests and the tags they make (see `help.ts` in contracts). The thread's starter, their
 * agents there, and the people tagged take part; nobody else sees the thread.
 */
export class HelpRequests extends Context.Service<
  HelpRequests,
  {
    readonly entries: Effect.Effect<HelpEntries>;
    /** The whole list now, then again on every change. */
    readonly stream: Stream.Stream<HelpEntries>;
    /** `author` absent: the owner. Alerts the others' phones. */
    readonly post: (input: {
      readonly post: HelpPost;
      readonly author: PersonId | undefined;
      readonly via: HelpEntryVia;
    }) => Effect.Effect<HelpEntry, HelpError>;
    /** Makes the thread private from someone again. Only its starter may. */
    readonly untag: (input: {
      readonly tag: HelpUntag;
      readonly author: PersonId | undefined;
    }) => Effect.Effect<void, HelpError>;
  }
>()("t3/help/HelpRequests") {}

interface HelpState {
  readonly revision: number;
  readonly entries: ReadonlyArray<HelpEntry>;
}

const toEntry = (record: HelpEntriesRepository.HelpEntryRecord): HelpEntry => {
  const { authorPersonId, ...rest } = record;
  return authorPersonId === null ? rest : { ...rest, authorPersonId };
};

const make = Effect.gen(function* () {
  const repository = yield* HelpEntriesRepository.HelpEntriesRepository;
  const people = yield* People.People;
  const directPush = yield* DirectPush.DirectPush;
  const environment = yield* ServerEnvironment;
  const settings = yield* ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;

  const unavailable = () => new HelpError({ reason: "unavailable" });
  const records = yield* repository.listEntries.pipe(
    Effect.tapError((cause) => Effect.logWarning("Could not read help requests", { cause })),
    Effect.orElseSucceed(() => []),
  );
  const stateRef = yield* Ref.make<HelpState>({ revision: 0, entries: records.map(toEntry) });
  const changes = yield* PubSub.unbounded<number>();
  const writeLock = yield* Semaphore.make(1);

  const entries: HelpRequests["Service"]["entries"] = Effect.zipWith(
    Ref.get(stateRef),
    people.tags,
    (state, tags) => ({
      ...state,
      tags: [...tags].flatMap(([threadId, viewers]) =>
        viewers.map((viewer) => ({ threadId, person: viewer ?? null })),
      ),
    }),
  );
  const changed = (added: ReadonlyArray<HelpEntry>) =>
    Ref.modify(stateRef, (state) => {
      const next = { revision: state.revision + 1, entries: [...state.entries, ...added] };
      return [next.revision, next] as const;
    }).pipe(Effect.flatMap((revision) => PubSub.publish(changes, revision)));

  const stream: HelpRequests["Service"]["stream"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before the first read so a change between them is not lost.
      const subscription = yield* PubSub.subscribe(changes);
      const first = yield* entries;
      return Stream.concat(
        Stream.make(first),
        Stream.fromSubscription(subscription).pipe(
          Stream.filter((revision) => revision > first.revision),
          Stream.mapEffect(() => entries),
        ),
      );
    }),
  );

  const personName = (personId: PersonId) =>
    people.active(personId).pipe(
      Effect.map((person) =>
        Option.getOrElse(
          Option.map(person, (p) => p.name),
          () => "",
        ),
      ),
    );
  const ownerName = settings.getSettings.pipe(
    Effect.map((current) => current.ownerName),
    Effect.orElseSucceed(() => ""),
  );

  /** Tells the others, on their phones. A failure is logged and never fails the post. */
  const alert = Effect.fnUntraced(function* (input: {
    readonly entry: HelpEntry;
    readonly title: string;
    readonly starter: PersonId | undefined;
    readonly tagged: ReadonlyArray<HelpPerson>;
    readonly named: ReadonlyArray<HelpPerson>;
  }) {
    const { entry, starter, tagged, named } = input;
    const author = entry.authorPersonId;
    const isStarter = author === starter;
    if (entry.kind === "solved" && isStarter) return;
    const name =
      (author === undefined ? yield* ownerName : yield* personName(author)) ||
      (author === undefined ? "The owner" : "Your teammate");
    const headline = (person: HelpPerson) => {
      if (entry.kind === "solved") return `${name} marked it solved`;
      if (named.includes(person)) return `${name} tagged you`;
      if (entry.kind === "request") {
        return `${entry.via === "agent" ? `${name}'s agent` : name} needs help`;
      }
      return isStarter ? `${name} added a note` : `${name} replied`;
    };
    const environmentId = yield* environment.getEnvironmentId;
    const body = entry.kind === "solved" ? input.title : `${input.title}: ${entry.body}`;
    const others =
      entry.kind === "solved"
        ? [starter ?? null]
        : [...new Set([starter ?? null, ...tagged])].filter(
            (person) => person !== (author ?? null),
          );
    // A tag outlives the project's share, so a tagged person may no longer see the thread.
    const readers = yield* Effect.filter(others, (person) =>
      people.allows(person ?? undefined, { threads: [entry.threadId] }),
    );
    yield* Effect.forEach(readers, (person) =>
      directPush.sendAlert({
        alert: helpAlert({
          environmentId,
          threadId: entry.threadId,
          title: headline(person),
          body,
        }),
        personId: person ?? undefined,
      }),
    );
  });

  /** The thread, who acts in it, and the one whose tags cover it. */
  const threadFor = Effect.fnUntraced(function* (threadId: ThreadId) {
    const thread = yield* repository.thread(threadId).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new HelpError({ reason: "unknown_thread" })),
          onSome: Effect.succeed,
        }),
      ),
    );
    const member = thread.createdByPersonId;
    // A removed member's threads are the owner's.
    const starter =
      member !== null && Option.isSome(yield* people.active(member)) ? member : undefined;
    const tagRoot = ((yield* people.threadOwners([threadId])).get(threadId)?.tagRootId ??
      threadId) as ThreadId;
    const tagged = ((yield* people.tags).get(tagRoot) ?? []).map(
      (viewer): HelpPerson => viewer ?? null,
    );
    return { thread, starter, tagRoot, tagged };
  });

  const post: HelpRequests["Service"]["post"] = Effect.fn("HelpRequests.post")(function* (input) {
    const { post, author, via } = input;
    const { entry, ...told } = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const { thread, starter, tagRoot, tagged } = yield* threadFor(post.threadId);
        const isStarter = author === starter;
        if (!isStarter && !tagged.includes(author ?? null)) {
          return yield* new HelpError({ reason: "not_a_party" });
        }
        const open =
          helpThreadState((yield* Ref.get(stateRef)).entries, post.threadId)?.open === true;
        const named = post.kind === "request" ? post.to : undefined;
        // With nobody left tagged, asking again tags the owner, or the request would reach no one.
        if (post.kind === "request" && open && named === undefined && tagged.length > 0) {
          return yield* new HelpError({ reason: "already_open" });
        }
        if (post.kind !== "request" && !open) return yield* new HelpError({ reason: "not_open" });

        // Asking without naming anyone asks the owner, unless the owner is the one asking.
        const wanted = named ?? (starter === undefined || post.kind !== "request" ? [] : [null]);
        const added = [...new Set(wanted)].filter(
          (person) => person !== (starter ?? null) && !tagged.includes(person),
        );
        // Only the starter decides who reads the thread.
        if (added.length > 0 && !isStarter) {
          return yield* new HelpError({ reason: "not_a_party" });
        }
        if (post.kind !== "solved" && isStarter && added.length === 0 && tagged.length === 0) {
          return yield* new HelpError({ reason: "owner_thread" });
        }
        for (const person of added) {
          if (person === null) continue;
          const access = yield* people.accessFor(person);
          if (access.kind !== "member" || !access.sharedProjectIds.has(thread.projectId)) {
            return yield* new HelpError({ reason: "not_shared" });
          }
        }

        const entryId = yield* random.uuidV4().pipe(Effect.mapError(unavailable));
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        const entry: HelpEntry = {
          entryId,
          threadId: post.threadId,
          projectId: thread.projectId,
          kind: post.kind === "request" && open ? "note" : post.kind,
          ...(author === undefined ? {} : { authorPersonId: author }),
          via,
          body: post.kind === "solved" ? "" : post.body,
          createdAt,
        };
        yield* Effect.forEach(added, (person) => people.tag(tagRoot, person ?? undefined)).pipe(
          Effect.mapError(unavailable),
        );
        yield* repository
          .insert({ ...entry, authorPersonId: author ?? null })
          .pipe(Effect.mapError(unavailable));
        yield* changed([entry]);
        return {
          entry,
          title: thread.title,
          starter,
          tagged: [...tagged, ...added],
          named: named ?? [],
        };
      }),
    );
    yield* alert({ entry, ...told }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not send a help alert", { threadId: entry.threadId, cause }),
      ),
      Effect.forkDetach,
    );
    return entry;
  });

  const untag: HelpRequests["Service"]["untag"] = Effect.fn("HelpRequests.untag")(function* ({
    tag,
    author,
  }) {
    yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const { starter, tagRoot } = yield* threadFor(tag.threadId);
        if (author !== starter) return yield* new HelpError({ reason: "not_a_party" });
        yield* people.untag(tagRoot, tag.person ?? undefined).pipe(Effect.mapError(unavailable));
        yield* changed([]);
      }),
    );
  });

  // A removed person loses their tags without a post here.
  yield* people.changes.pipe(
    Stream.filter((change) => change.type === "removed"),
    Stream.runForEach(() => changed([])),
    Effect.forkScoped,
  );

  return HelpRequests.of({ entries, stream, post, untag });
});

export const layer = Layer.effect(HelpRequests, make).pipe(
  Layer.provide(HelpEntriesRepository.layer),
);
