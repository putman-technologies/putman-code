// oxlint-disable t3code/no-mock-soup-in-tests -- PutmanCode test written before this rule; port it to an app-flow harness.
import { render } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import type { SecondBrainGraph, SecondBrainNote } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const { plan, graph, state } = vi.hoisted(() => {
  const plan: SecondBrainNote = {
    noteId: "plan",
    title: "Launch plan",
    body: "Next: [[Ideas]] and #launch",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const graph: SecondBrainGraph = {
    enabled: true,
    truncated: false,
    nodes: [
      {
        id: "project",
        kind: "project",
        label: "Site",
        ref: "site",
        missing: false,
        count: 0,
        updatedAt: null,
      },
      {
        id: "note:plan",
        kind: "note",
        label: "Launch plan",
        ref: "plan",
        missing: false,
        count: 0,
        updatedAt: plan.updatedAt,
      },
      {
        id: "ghost:ideas",
        kind: "note",
        label: "Ideas",
        ref: "Ideas",
        missing: true,
        count: 0,
        updatedAt: null,
      },
      {
        id: "tag:launch",
        kind: "tag",
        label: "launch",
        ref: "launch",
        missing: false,
        count: 1,
        updatedAt: null,
      },
    ],
    edges: [
      { source: "note:plan", target: "ghost:ideas", kind: "link" },
      { source: "note:plan", target: "tag:launch", kind: "tag" },
    ],
  };
  return { plan, graph, state: { run: vi.fn() } };
});

vi.mock(import("../../state/secondBrain"), async () => {
  const { Atom } = await import("effect/reactivity");
  const success = (value: unknown) => Atom.make(() => ({ _tag: "Success", value, waiting: false }));
  const graphAtom = success(graph);
  const noteAtom = success(plan);
  const allowed = Atom.make(true);
  const command = { permissionAtom: () => allowed };
  return {
    secondBrain: {
      graph: () => graphAtom,
      note: () => noteAtom,
      saveNote: command,
      deleteNote: command,
      deleteEntry: command,
      clear: command,
    },
  } as never;
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.run) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [
    { environmentId: "env", id: "site", title: "Site", secondBrainEnabled: true, isScratch: false },
  ]) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [
      {
        environmentId: "env",
        label: "Server",
        serverConfig: { environment: { capabilities: { secondBrainNotes: true } } },
      },
    ],
  })) as never,
}));

import BrainPage from "./BrainPage";

it("opens a note from the list and offers to create a note its link points to", async () => {
  state.run.mockReset();
  state.run.mockResolvedValue({
    _tag: "Success",
    value: { ...plan, noteId: "ideas", title: "Ideas", body: "First idea" },
  });
  await using screen = await render(
    <RegistryProvider>
      <BrainPage />
    </RegistryProvider>,
  );
  await screen
    .getByRole("navigation", { name: "Second Brain contents" })
    .getByRole("button", { name: "Launch plan" })
    .click();
  await screen.getByRole("button", { name: "Ideas" }).click();
  await expect.element(page.getByRole("textbox", { name: "Note title" })).toHaveValue("Ideas");
  await userEvent.type(page.getByRole("textbox", { name: "Note text" }), "First idea");
  await page.getByRole("button", { name: "Create note" }).click();
  expect(state.run).toHaveBeenCalledWith({
    environmentId: "env",
    input: { projectId: "site", noteId: null, title: "Ideas", body: "First idea" },
  });
  // The saved note opens without asking to discard the edits that were just saved.
  await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
});
