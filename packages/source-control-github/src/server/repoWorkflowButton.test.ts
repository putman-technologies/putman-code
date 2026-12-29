import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { RepoWorkflowButtonRequest } from "@t3tools/contracts";
import type { GitHubRestInput } from "./GitHubRest.ts";
import { repoWorkflowButton, repoWorkflowRun } from "./repoWorkflowButton.ts";

const ref = { host: "github.com", cwd: "/project", repository: "team/project", number: 66 };
const workflow = { id: 45, name: "Dry run", path: ".github/workflows/dry.yml", state: "active" };
const yaml = `on:
  workflow_dispatch:
    inputs:
      action:
        required: true
        type: choice
        options: [check, stage]
      source_sha:
        required: true
        type: string
`;

function fakeGitHub(merged: boolean) {
  const posts: GitHubRestInput[] = [];
  const api = {
    rest: (input: GitHubRestInput) => {
      const path = input.path;
      let body: string;
      if (input.method === "POST") {
        posts.push(input);
        body = JSON.stringify({ workflow_run_id: 17 });
      } else if (path === "repos/team/project") body = JSON.stringify({ default_branch: "main" });
      else if (path.endsWith("/actions/runs/17"))
        body = JSON.stringify({
          id: 17,
          run_number: 482,
          status: "completed",
          conclusion: "success",
          html_url: "https://github.com/team/project/actions/runs/17",
          updated_at: "2026-12-29T17:46:00Z",
        });
      else if (path.endsWith("/dry.yml?ref=main")) body = yaml;
      else if (path.endsWith("/ci.yml?ref=main")) body = "on: [push]";
      else if (path.endsWith("/pulls/66"))
        body = JSON.stringify({ merged, merge_commit_sha: "abc", base: { ref: "release/1.0" } });
      else if (path.includes("/actions/workflows?"))
        body = JSON.stringify({
          total_count: 2,
          workflows: [workflow, { ...workflow, id: 46, path: ".github/workflows/ci.yml" }],
        });
      else if (path.endsWith("/actions/workflows/45")) body = JSON.stringify(workflow);
      else if (path.endsWith("/dry.yml?ref=release%2F1.0")) body = yaml;
      else if (path.endsWith("/ci.yml?ref=release%2F1.0")) body = "on: [push, pull_request]";
      else throw new Error("Unexpected route " + path);
      return Effect.succeed({
        status: 200,
        headers: {},
        body,
        truncated: false,
        invalidUtf8: false,
      });
    },
  };
  return {
    posts,
    run: (request: RepoWorkflowButtonRequest) => repoWorkflowButton(api, { ...ref, request }),
    deploy: (request: RepoWorkflowButtonRequest) =>
      repoWorkflowButton(api, {
        host: ref.host,
        cwd: ref.cwd,
        repository: ref.repository,
        request,
      }),
    runStatus: () => repoWorkflowRun(api, { ...ref, runId: 17 }),
  };
}

describe("PR workflow button", () => {
  it.effect("lists manual workflows and their inputs without running them", () =>
    Effect.gen(function* () {
      const host = fakeGitHub(false);
      expect(yield* host.run({ kind: "list" })).toMatchObject({
        kind: "list",
        base: "release/1.0",
        mergeSha: null,
        workflows: [
          {
            id: 45,
            fields: [
              { name: "action", options: ["check", "stage"] },
              { name: "source_sha", required: true },
            ],
          },
        ],
      });
      expect(host.posts).toHaveLength(0);
    }),
  );
  it.effect("dispatches once to the merged base branch and links the specific run", () =>
    Effect.gen(function* () {
      const host = fakeGitHub(true);
      const inputs = { action: "check", source_sha: "abc" };
      expect(yield* host.run({ kind: "run", workflowId: 45, inputs })).toMatchObject({
        kind: "dispatched",
        url: "https://github.com/team/project/actions/runs/17",
      });
      expect(host.posts).toMatchObject([
        {
          method: "POST",
          path: "repos/team/project/actions/workflows/45/dispatches",
          body: { ref: "release/1.0", inputs },
        },
      ]);
    }),
  );
  it.effect(
    "rejects unmerged pull requests, missing inputs and unknown choices before dispatch",
    () =>
      Effect.gen(function* () {
        const open = fakeGitHub(false),
          merged = fakeGitHub(true);
        const beforeMerge = yield* Effect.flip(
          open.run({ kind: "run", workflowId: 45, inputs: {} }),
        );
        const missing = yield* Effect.flip(
          merged.run({ kind: "run", workflowId: 45, inputs: { action: "check" } }),
        );
        const invalid = yield* Effect.flip(
          merged.run({
            kind: "run",
            workflowId: 45,
            inputs: { action: "delete", source_sha: "abc" },
          }),
        );
        expect(beforeMerge.message).toMatch(/Merge this pull request/);
        expect(missing.message).toMatch(/source_sha/);
        expect(invalid.message).toMatch(/Invalid choice/);
        expect([...open.posts, ...merged.posts]).toHaveLength(0);
      }),
  );
  it.effect(
    "without a pull request, lists and runs on the default branch and returns the run",
    () =>
      Effect.gen(function* () {
        const host = fakeGitHub(false);
        expect(yield* host.deploy({ kind: "list" })).toMatchObject({
          kind: "list",
          base: "main",
          mergeSha: null,
          workflows: [{ id: 45 }],
        });
        const inputs = { action: "stage", source_sha: "abc" };
        expect(yield* host.deploy({ kind: "run", workflowId: 45, inputs })).toEqual({
          kind: "dispatched",
          base: "main",
          url: "https://github.com/team/project/actions/runs/17",
          runId: 17,
        });
        expect(host.posts).toMatchObject([{ body: { ref: "main", inputs } }]);
      }),
  );
  it.effect("reads a workflow run's status", () =>
    Effect.gen(function* () {
      expect(yield* fakeGitHub(false).runStatus()).toEqual({
        id: 17,
        runNumber: 482,
        status: "completed",
        conclusion: "success",
        url: "https://github.com/team/project/actions/runs/17",
        updatedAt: "2026-12-29T17:46:00Z",
      });
    }),
  );
});
