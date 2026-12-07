import { describe, expect, it } from "vite-plus/test";

import {
  parseSecondBrainText,
  renameSecondBrainNoteLinks,
  secondBrainLinks,
  secondBrainTitleProblem,
} from "./secondBrainLinks.ts";

describe("Second Brain links", () => {
  it("finds wikilinks, chat and file links and tags, once each", () => {
    expect(
      secondBrainLinks(
        [
          "See [[Launch plan]] and [[launch  PLAN|the plan]] or [[Launch plan#Risks]].",
          "Discussed in [[chat:thread-1|kickoff]], drafted in [[file:docs/brief.pdf]].",
          "#design #Design #ux/research #2024 issue#4 (#idea)",
        ].join("\n"),
      ),
    ).toEqual([
      { kind: "note", target: "Launch plan" },
      { kind: "chat", target: "thread-1" },
      { kind: "file", target: "docs/brief.pdf" },
      { kind: "tag", target: "design" },
      { kind: "tag", target: "ux/research" },
      { kind: "tag", target: "idea" },
    ]);
  });

  it("ignores code, headings, URL fragments and Markdown link targets", () => {
    expect(
      secondBrainLinks(
        [
          "# Heading",
          "`[[Not a link]]` and `#nope`",
          "```md",
          "[[Inside fence]] #fenced",
          "```",
          "[docs](#section) https://example.com/page#frag https://example.com/?#q [[]] [[chat:]]",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("keeps every character so a parsed note joins back to the original", () => {
    const body = "a [[B|c]] #d `e` [f](#g)\n```\n[[h]]\n```\ntail";
    expect(
      parseSecondBrainText(body)
        .map((segment) => segment.text)
        .join(""),
    ).toBe(body);
  });

  it("renames links to a note but keeps labels, headings and other links", () => {
    expect(
      renameSecondBrainNoteLinks(
        "[[Old]] [[old|label]] [[Old#Part]] [[Older]] `[[Old]]`",
        "old",
        "New name",
      ),
    ).toBe("[[New name]] [[New name|label]] [[New name#Part]] [[Older]] `[[Old]]`");
  });

  it("rejects titles that could not be linked", () => {
    expect(secondBrainTitleProblem("  ")).toBe("empty");
    expect(secondBrainTitleProblem("x".repeat(201))).toBe("too-long");
    for (const title of ["a|b", "a]]", "#tag", "chat:abc", "bell\u0007", "../../etc/passwd#"]) {
      expect(secondBrainTitleProblem(title)).toBe("invalid");
    }
    expect(secondBrainTitleProblem("Ideas / 2025: Q1")).toBeNull();
  });
});
