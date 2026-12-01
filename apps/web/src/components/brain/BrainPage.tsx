import { useAtomValue, RegistryContext } from "@effect/atom-react";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useContext, useState } from "react";
import { useGT } from "gt-react";
import { BrainIcon, SearchIcon } from "lucide-react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironments } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { isElectron } from "../../env";

const browse = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  tag: WS_METHODS.brainBrowse,
  label: "second-brain:browse",
  staleTimeMs: 0,
});
const keyOf = (p: EnvironmentProject) => JSON.stringify([p.environmentId, p.id]);

export default function BrainPage() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const projects = useProjects().filter((p) => p.secondBrainEnabled && !p.isScratch);
  const [selected, setSelected] = useState("");
  const project = projects.find((p) => keyOf(p) === selected) ?? projects[0];
  return (
    <SidebarInset aria-label={gt("Second Brain")} className="h-dvh min-w-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <BrainIcon className="size-4" />
        <h1 className="text-sm font-semibold">{gt("Second Brain")}</h1>
      </WorkspacePageHeader>
      <div className="overflow-auto">
        <div className="mx-auto grid w-full max-w-3xl gap-6 px-5 py-8 md:px-8">
          {project ? (
            <>
              <label className="grid gap-1.5 text-sm font-medium">
                {gt("Project")}
                <select
                  className="rounded-lg border border-border bg-background px-3 py-2"
                  value={keyOf(project)}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  {projects.map((p) => (
                    <option key={keyOf(p)} value={keyOf(p)}>
                      {[
                        p.title,
                        environments.length > 1
                          ? environments.find((e) => e.environmentId === p.environmentId)?.label
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </option>
                  ))}
                </select>
              </label>
              <BrainEntries key={keyOf(project)} project={project} />
            </>
          ) : (
            <p>
              {gt(
                "Enable “Save this project to Second Brain” in Project Settings to browse its saved work here.",
              )}
            </p>
          )}
        </div>
      </div>
    </SidebarInset>
  );
}
function BrainEntries({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const atom = browse({
    environmentId: project.environmentId,
    input: { projectId: project.id, query, offset },
  });
  const result = useAtomValue(atom);
  return (
    <>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(draft.trim());
          setOffset(0);
        }}
      >
        <Input
          aria-label={gt("Search saved work")}
          maxLength={512}
          placeholder={gt("Search saved work")}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button size="icon" type="submit" aria-label={gt("Search saved work")}>
          <SearchIcon className="size-4" />
        </Button>
      </form>
      {result._tag === "Initial" ? (
        <p role="status">{gt("Loading saved work…")}</p>
      ) : result._tag === "Failure" ? (
        <div role="alert">
          {gt("Could not load saved work. Check the connection and VPS version.")}{" "}
          <Button variant="ghost" onClick={() => registry.refresh(atom)}>
            {gt("Retry")}
          </Button>
        </div>
      ) : (
        <>
          {!result.value.entries.length && (
            <p className="text-muted-foreground">
              {query ? gt("No saved entries match your search.") : gt("No saved entries yet.")}
            </p>
          )}
          {result.value.entries.map((e) => (
            <article
              className="grid gap-2 border-b border-border pb-5"
              key={JSON.stringify([e.kind, e.sourceId])}
            >
              <header className="flex justify-between gap-3 text-sm">
                <strong>
                  {e.kind === "user"
                    ? gt("You")
                    : e.kind === "assistant"
                      ? gt("Assistant")
                      : gt("Checkpoint")}
                </strong>
                <time dateTime={e.recordedAt} className="text-muted-foreground">
                  {new Date(e.recordedAt).toLocaleString()}
                </time>
              </header>
              <p className="whitespace-pre-wrap break-words text-sm leading-6">{e.excerpt}</p>
              {e.files.length > 0 && (
                <ul className="list-inside list-disc text-sm">
                  {e.files.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              )}
              {e.filesPending && <small>{gt("Saving files…")}</small>}
            </article>
          ))}
          <nav aria-label={gt("Saved entries")} className="flex gap-2">
            {offset > 0 && (
              <Button variant="outline" onClick={() => setOffset(offset - 15)}>
                {gt("Previous")}
              </Button>
            )}
            {result.value.hasMore && (
              <Button variant="outline" onClick={() => setOffset(offset + 15)}>
                {gt("Next")}
              </Button>
            )}
          </nav>
        </>
      )}
    </>
  );
}
