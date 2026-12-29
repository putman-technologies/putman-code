import {
  type HelpEntries,
  type HelpEntry,
  HelpError,
  type HelpEntryVia,
  type HelpPost,
  helpThreadState,
  type PersonId,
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
 * Help requests on members' threads (see `help.ts` in contracts). Only the member who started a
 * thread, their agents there, and the owner take part; anyone who can see the thread sees them.
 */
export class HelpRequests extends Context.Service<
  HelpRequests,
  {
    readonly entries: Effect.Effect<HelpEntries>;
    /** The whole list now, then again on every change. */
    readonly stream: Stream.Stream<HelpEntries>;
    /** `author` absent: the owner. Alerts the other side's phones. */
    readonly post: (input: {
      readonly post: HelpPost;
      readonly author: PersonId | undefined;
      readonly via: HelpEntryVia;
    }) => Effect.Effect<HelpEntry, HelpError>;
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

  const entries: HelpRequests["Service"]["entries"] = Ref.get(stateRef);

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

  /** Tells the other side, on their phones. A failure is logged and never fails the post. */
  const alert = Effect.fnUntraced(function* (
    entry: HelpEntry,
    thread: HelpEntriesRepository.HelpThreadRecord,
    member: PersonId,
  ) {
    const environmentId = yield* environment.getEnvironmentId;
    const send = (title: string, body: string, personId: PersonId | undefined) =>
      directPush.sendAlert({
        alert: helpAlert({ environmentId, threadId: entry.threadId, title, body }),
        personId,
      });
    if (entry.authorPersonId !== undefined) {
      const name = (yield* personName(member)) || "Your teammate";
      if (entry.kind === "request") {
        const who = entry.via === "agent" ? `${name}'s agent` : name;
        return yield* send(`${who} needs help`, `${thread.title}: ${entry.body}`, undefined);
      }
      if (entry.kind === "note") {
        return yield* send(`${name} added a note`, `${thread.title}: ${entry.body}`, undefined);
      }
      return;
    }
    const owner = (yield* ownerName) || "The owner";
    if (entry.kind === "note") {
      return yield* send(`${owner} replied`, `${thread.title}: ${entry.body}`, member);
    }
    if (entry.kind === "solved") {
      return yield* send(`${owner} marked it solved`, thread.title, member);
    }
  });

  const post: HelpRequests["Service"]["post"] = Effect.fn("HelpRequests.post")(function* (input) {
    const { post, author, via } = input;
    const thread = yield* repository.thread(post.threadId).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new HelpError({ reason: "unknown_thread" })),
          onSome: Effect.succeed,
        }),
      ),
    );
    const member = thread.createdByPersonId;
    if (member === null) return yield* new HelpError({ reason: "owner_thread" });
    // Agents write only as the member, in the member's own thread.
    if (author !== undefined && author !== member) {
      return yield* new HelpError({ reason: "not_a_party" });
    }
    if (post.kind === "request" && author === undefined) {
      return yield* new HelpError({ reason: "not_a_party" });
    }

    const entry = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const current = helpThreadState((yield* Ref.get(stateRef)).entries, post.threadId);
        const open = current?.open === true;
        if (post.kind === "request" && open) {
          return yield* new HelpError({ reason: "already_open" });
        }
        if (post.kind !== "request" && !open) return yield* new HelpError({ reason: "not_open" });
        const entryId = yield* random.uuidV4().pipe(Effect.mapError(unavailable));
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        const entry: HelpEntry = {
          entryId,
          threadId: post.threadId,
          projectId: thread.projectId,
          kind: post.kind,
          ...(author === undefined ? {} : { authorPersonId: author }),
          via,
          body: post.kind === "solved" ? "" : post.body,
          createdAt,
        };
        yield* repository
          .insert({ ...entry, authorPersonId: author ?? null })
          .pipe(Effect.mapError(unavailable));
        const revision = yield* Ref.modify(stateRef, (state) => {
          const next = { revision: state.revision + 1, entries: [...state.entries, entry] };
          return [next.revision, next] as const;
        });
        yield* PubSub.publish(changes, revision);
        return entry;
      }),
    );
    yield* alert(entry, thread, member).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not send a help alert", { threadId: entry.threadId, cause }),
      ),
      Effect.forkDetach,
    );
    return entry;
  });

  return HelpRequests.of({ entries, stream, post });
});

export const layer = Layer.effect(HelpRequests, make).pipe(
  Layer.provide(HelpEntriesRepository.layer),
);
