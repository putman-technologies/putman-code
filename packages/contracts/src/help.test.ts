import { describe, expect, it } from "vite-plus/test";

import { PersonId, ProjectId, ThreadId } from "./baseSchemas.ts";
import { type HelpEntry, helpThreadState, openHelpRequests } from "./help.ts";

const joelene = PersonId.make("person-joelene");
const project = ProjectId.make("project-1");
let sequence = 0;
const entry = (
  threadId: string,
  kind: HelpEntry["kind"],
  options: { readonly owner?: boolean; readonly body?: string } = {},
): HelpEntry => {
  sequence += 1;
  return {
    entryId: `entry-${sequence}`,
    threadId: ThreadId.make(threadId),
    projectId: project,
    kind,
    ...(options.owner === true ? {} : { authorPersonId: joelene }),
    via: "person",
    body: options.body ?? (kind === "solved" ? "" : `${kind} ${sequence}`),
    createdAt: `2026-12-29T00:00:${String(sequence).padStart(2, "0")}.000Z`,
  };
};

describe("helpThreadState", () => {
  it("follows the newest request on a thread through its notes and solve", () => {
    const first = entry("a", "request");
    const firstNote = entry("a", "note", { owner: true });
    const firstSolved = entry("a", "solved", { owner: true });
    const elsewhere = entry("b", "request");
    const second = entry("a", "request");
    const secondNote = entry("a", "note");
    const entries = [first, firstNote, firstSolved, elsewhere, second, secondNote];

    expect(helpThreadState(entries.slice(0, 3), "a")).toEqual({
      open: false,
      request: first,
      notes: [firstNote],
      solved: firstSolved,
      earlier: 0,
    });
    expect(helpThreadState(entries, "a")).toEqual({
      open: true,
      request: second,
      notes: [secondNote],
      solved: null,
      earlier: 1,
    });
    expect(helpThreadState(entries, "missing")).toBeNull();
    // A stray note or solve before any request is ignored.
    expect(helpThreadState([entry("c", "note"), entry("c", "solved")], "c")).toBeNull();
  });

  it("lists the threads still waiting for help, newest first", () => {
    const a = entry("a", "request");
    const b = entry("b", "request");
    const c = entry("c", "request");
    expect(openHelpRequests([a, b, entry("a", "solved", { owner: true }), c])).toEqual([c, b]);
  });
});
