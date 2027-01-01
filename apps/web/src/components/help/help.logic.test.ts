import { helpAuthor, helpRole } from "@t3tools/client-runtime/state/help";
import type { EnvironmentPeople } from "@t3tools/client-runtime/state/people";
import { type HelpEntry, PersonId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { helpEntriesToAnnounce } from "./help.logic";

const joelene = PersonId.make("person-joelene");
const sam = PersonId.make("person-sam");
const people = (self: PersonId | undefined, privateThreads = false): EnvironmentPeople => ({
  privateThreads,
  selfPersonId: self,
  byId: new Map([
    [joelene, { personId: joelene, name: "Joelene" }],
    [sam, { personId: sam, name: "Sam" }],
  ]),
});
const asOwner = people(undefined);
const asJoelene = people(joelene);
const asSam = people(sam);

const entry = (
  entryId: string,
  threadId: string,
  kind: HelpEntry["kind"],
  author: PersonId | undefined,
  via: HelpEntry["via"] = "person",
): HelpEntry => ({
  entryId,
  threadId: ThreadId.make(threadId),
  projectId: ProjectId.make("project-1"),
  kind,
  ...(author === undefined ? {} : { authorPersonId: author }),
  via,
  body: kind === "solved" ? "" : entryId,
  createdAt: "2026-12-29T00:00:00.000Z",
});

describe("helpRole", () => {
  it("lets the owner answer, the thread's member ask, and others read", () => {
    expect(helpRole(asOwner, joelene)).toBe("answerer");
    expect(helpRole(asJoelene, joelene)).toBe("requester");
    expect(helpRole(asSam, joelene)).toBe("reader");
    // The owner's own threads and servers without people have no help.
    expect(helpRole(asOwner, undefined)).toBeNull();
    expect(helpRole(null, joelene)).toBeNull();
    // Only the people tagged see a private thread, so each of them may answer.
    expect(helpRole(people(undefined, true), undefined)).toBe("requester");
    expect(helpRole(people(joelene, true), undefined)).toBe("answerer");
    expect(helpRole(people(undefined, true), joelene)).toBe("answerer");
  });
});

describe("helpAuthor", () => {
  it("names each side as the viewer sees it", () => {
    const fromOwner = entry("n1", "t", "note", undefined);
    const fromAgent = entry("r1", "t", "request", joelene, "agent");
    expect(helpAuthor(fromOwner, asOwner, "Austin")).toEqual({ kind: "you", agent: false });
    expect(helpAuthor(fromOwner, asJoelene, "Austin")).toEqual({ kind: "owner", name: "Austin" });
    expect(helpAuthor(fromAgent, asJoelene, "")).toEqual({ kind: "you", agent: true });
    expect(helpAuthor(fromAgent, asOwner, "")).toEqual({
      kind: "person",
      name: "Joelene",
      agent: true,
    });
  });
});

describe("helpEntriesToAnnounce", () => {
  const entries = [
    entry("ask", "hers", "request", joelene),
    entry("owner-note", "hers", "note", undefined),
    entry("her-note", "hers", "note", joelene),
    entry("her-solve", "hers", "solved", joelene),
    entry("sam-ask", "sams", "request", sam),
    entry("owner-on-sams", "sams", "note", undefined),
  ];
  const ids = (viewer: EnvironmentPeople | null, isNew: (e: HelpEntry) => boolean = () => true) =>
    helpEntriesToAnnounce(entries, isNew, viewer).map((e) => e.entryId);

  it("tells the owner about members' requests and notes, not their solves", () => {
    expect(ids(asOwner)).toEqual(["ask", "her-note", "sam-ask"]);
  });

  it("tells a member only about the owner's answers on their own threads", () => {
    expect(ids(asJoelene)).toEqual(["owner-note"]);
    expect(ids(asSam)).toEqual(["owner-on-sams"]);
  });

  it("tells everyone in a private thread what the others wrote, and its asker of a solve", () => {
    expect(ids(people(undefined, true))).toEqual(
      ["ask", "her-note", "her-solve", "sam-ask"].filter((id) => id !== "her-solve"),
    );
    expect(ids(people(joelene, true))).toEqual(["owner-note", "sam-ask", "owner-on-sams"]);
  });

  it("skips what was announced or came before the app started", () => {
    expect(ids(asOwner, (e) => e.entryId !== "ask")).toEqual(["her-note", "sam-ask"]);
    expect(ids(null)).toEqual([]);
  });
});
