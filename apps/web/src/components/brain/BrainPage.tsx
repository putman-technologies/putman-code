import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  secondBrainDraftKey,
  secondBrainDrafts,
  secondBrainErrorMessage,
} from "@t3tools/client-runtime/state/second-brain";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { SecondBrainSearchHit } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react";
import { BrainIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { useContext, useState } from "react";

import { isElectron } from "../../env";
import { ensureLocalApi } from "../../localApi";
import { useEnvironments } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { secondBrain } from "../../state/secondBrain";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BrainGraph } from "./BrainGraph";
import { BrainEntries, BrainLibrary, brainItemForNode, type BrainItem } from "./BrainLibrary";
import { BrainSearch } from "./BrainSearch";

const projectKey = (project: EnvironmentProject) =>
  JSON.stringify([project.environmentId, project.id]);

export default function BrainPage() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const projects = useProjects().filter((p) => p.secondBrainEnabled && !p.isScratch);
  const [selection, setSelection] = useState<{
    readonly project: string;
    readonly item: BrainItem | null;
  }>({ project: "", item: null });
  const [view, setView] = useState<"library" | "map">("library");
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const clearBrain = useAtomCommand(secondBrain.clear, { reportFailure: false });
  const project = projects.find((p) => projectKey(p) === selection.project) ?? projects[0];
  const item = project && projectKey(project) === selection.project ? selection.item : null;
  const current = project ? projectKey(project) : "";
  // Where the open note's unsaved edits wait in `secondBrainDrafts`. The editor keeps them there
  // as they are typed and drops them on save, so a save that navigates finds none.
  const openDraftKey =
    project && (item?.kind === "note" || item?.kind === "new")
      ? secondBrainDraftKey({
          environmentId: project.environmentId,
          projectId: project.id,
          noteId: item.kind === "note" ? item.noteId : null,
          title: item.kind === "new" ? item.title : "",
        })
      : null;
  const canClear = useAtomValue(secondBrain.clear.permissionAtom(project?.environmentId ?? null));
  const supportsNotes = (p: EnvironmentProject) =>
    environments.find((e) => e.environmentId === p.environmentId)?.serverConfig?.environment
      .capabilities.secondBrainNotes === true;
  const projectLabel = (p: EnvironmentProject) =>
    [
      p.title,
      environments.length > 1
        ? environments.find((e) => e.environmentId === p.environmentId)?.label
        : null,
    ]
      .filter(Boolean)
      .join(" · ");

  /** Every way off the current note goes through here, so unsaved edits are never lost silently. */
  const go = async (
    next: { readonly project: string; readonly item: BrainItem | null },
    nextView: "library" | "map" = "library",
  ) => {
    // The map, a search, or the same note again keeps the edits: its editor restores the draft.
    const sameNote = next.project === current && JSON.stringify(next.item) === JSON.stringify(item);
    if (openDraftKey !== null && secondBrainDrafts.get(openDraftKey) !== null && !sameNote) {
      const confirmed = await ensureLocalApi().dialogs.confirm(
        [gt`Discard unsaved changes?`, gt`Your edits to this note are not saved.`].join("\n"),
        { variant: "destructive" },
      );
      if (!confirmed) return;
      secondBrainDrafts.discard(openDraftKey);
    }
    setSelection(next);
    setView(nextView);
    setQuery("");
    setDraft("");
  };
  const select = (next: BrainItem | null) => void go({ project: current, item: next });
  const openHit = (target: EnvironmentProject, hit: SecondBrainSearchHit) =>
    void go({
      project: projectKey(target),
      item:
        hit.kind === "note" && hit.noteId
          ? { kind: "note", noteId: hit.noteId }
          : hit.threadId
            ? { kind: "chat", threadId: hit.threadId }
            : null,
    });
  const clear = async () => {
    if (!project) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [
        gt`Clear Second Brain for ${{ project: project.title }}?`,
        gt`This deletes its saved chats, copied files and notes on ${{ environment: environments.find((e) => e.environmentId === project.environmentId)?.label ?? gt`this server` }}. Chats in the project do not change.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const result = await clearBrain({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not clear Second Brain`,
            description: secondBrainErrorMessage(squashAtomCommandFailure(result), m),
          }),
        );
      return;
    }
    if (openDraftKey !== null) secondBrainDrafts.discard(openDraftKey);
    setSelection({ project: current, item: null });
  };

  return (
    <SidebarInset aria-label={gt`Second Brain`} className="h-dvh min-w-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <BrainIcon className="size-4" />
        <h1 className="text-sm font-semibold">{gt`Second Brain`}</h1>
      </WorkspacePageHeader>
      {project ? (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <select
              aria-label={gt`Project`}
              className="h-7 max-w-60 rounded-md border border-input bg-background px-2 text-sm"
              value={current}
              onChange={(event) => void go({ project: event.target.value, item: null }, view)}
            >
              {projects.map((p) => (
                <option key={projectKey(p)} value={projectKey(p)}>
                  {projectLabel(p)}
                </option>
              ))}
            </select>
            <ToggleGroup
              aria-label={gt`Second Brain view`}
              variant="segmented"
              value={query ? [] : [view]}
              onValueChange={(next) => {
                if (next[0] === "library" || next[0] === "map")
                  void go({ project: current, item }, next[0]);
              }}
            >
              <Toggle value="library">{gt`Library`}</Toggle>
              <Toggle value="map">{gt`Map`}</Toggle>
            </ToggleGroup>
            <form
              role="search"
              className="ms-auto w-full max-w-72"
              onSubmit={(event) => {
                event.preventDefault();
                setQuery(draft.trim());
              }}
            >
              <InputGroup>
                <InputGroupAddon>
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  size="sm"
                  type="search"
                  maxLength={512}
                  aria-label={gt`Search all projects`}
                  placeholder={gt`Search all projects`}
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    if (!event.target.value) setQuery("");
                  }}
                />
              </InputGroup>
            </form>
            <Button
              size="icon-sm"
              variant="ghost-destructive"
              aria-label={gt`Clear Second Brain`}
              disabled={!canClear || !supportsNotes(project)}
              onClick={() => void clear()}
            >
              <Trash2Icon />
            </Button>
          </div>
          {query ? (
            <BrainSearch
              query={query}
              projects={projects.filter(supportsNotes)}
              projectKey={projectKey}
              projectLabel={projectLabel}
              onOpen={openHit}
            />
          ) : (
            <ProjectBrain
              key={current}
              project={project}
              view={view}
              item={item}
              onSelect={select}
              onShowMap={() => void go({ project: current, item }, "map")}
              supportsNotes={supportsNotes(project)}
            />
          )}
        </>
      ) : (
        <Empty>
          <EmptyHeader>
            <BrainIcon className="mx-auto mb-2 size-8 text-muted-foreground" aria-hidden />
            <EmptyTitle>{gt`Second Brain is off for every project`}</EmptyTitle>
            <EmptyDescription>
              {gt`Turn on “Save this project to Second Brain” in a project's settings. Its chats and attached files are saved here, and you can write linked notes and explore them on a map.`}
            </EmptyDescription>
            <div className="mt-4 flex justify-center">
              <Button size="sm" onClick={() => void navigate({ to: "/settings/projects" })}>
                {gt`Open project settings`}
              </Button>
            </div>
          </EmptyHeader>
        </Empty>
      )}
    </SidebarInset>
  );
}

interface ProjectBrainProps {
  readonly project: EnvironmentProject;
  readonly view: "library" | "map";
  readonly item: BrainItem | null;
  readonly onSelect: (item: BrainItem | null) => void;
  readonly onShowMap: () => void;
}

function ProjectBrain({
  supportsNotes,
  ...props
}: ProjectBrainProps & { readonly supportsNotes: boolean }) {
  const gt = useGT();
  if (supportsNotes) return <ProjectBrainGraph {...props} />;
  return (
    <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
      <div className="mx-auto grid w-full max-w-3xl gap-5 px-5 py-5">
        <p className="text-sm text-muted-foreground">
          {gt`Update PutmanCode on this project's server to use notes, the map and search.`}
        </p>
        <BrainEntries environmentId={props.project.environmentId} projectId={props.project.id} />
      </div>
    </div>
  );
}

function ProjectBrainGraph({ project, view, item, onSelect, onShowMap }: ProjectBrainProps) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const atom = secondBrain.graph({
    environmentId: project.environmentId,
    input: { projectId: project.id },
  });
  const result = useAtomValue(atom);
  if (result._tag === "Initial")
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        {gt`Loading Second Brain…`}
      </p>
    );
  if (result._tag === "Failure")
    return (
      <div role="alert" className="p-6 text-sm">
        {secondBrainErrorMessage(Cause.squash(result.cause), m)}{" "}
        <Button variant="ghost" size="sm" onClick={() => registry.refresh(atom)}>
          {gt`Retry`}
        </Button>
      </div>
    );
  const graph = result.value;
  if (view === "map")
    return (
      <BrainGraph
        graph={graph}
        onOpen={(node) => {
          if (node.kind !== "project") onSelect(brainItemForNode(node));
        }}
      />
    );
  return (
    <BrainLibrary
      environmentId={project.environmentId}
      projectId={project.id}
      graph={graph}
      item={item}
      onSelect={onSelect}
      onShowMap={onShowMap}
    />
  );
}
