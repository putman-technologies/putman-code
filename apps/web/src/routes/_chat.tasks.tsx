import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { linearBoardUrl, TASKS_PARTITION } from "@t3tools/shared/linearBoard";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { useLocalStorage } from "../hooks/useLocalStorage";

export const Route = createFileRoute("/_chat/tasks")({
  // A Linear link opened elsewhere in the app shows here instead of the saved board.
  validateSearch: (search: Record<string, unknown>): { open?: string } =>
    typeof search.open === "string" && linearBoardUrl(search.open) ? { open: search.open } : {},
  beforeLoad: () => {
    if (!isElectron) {
      throw redirect({
        to: "/issues",
        search: { who: "all", status: "open", host: "linear.app" },
        replace: true,
      });
    }
  },
  component: TasksPage,
});

function TasksPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const { open } = Route.useSearch();
  const [saved, save] = useLocalStorage("putmancode:linear-board", "", Schema.String);
  const board = linearBoardUrl(saved);
  const link = open === undefined ? null : linearBoardUrl(open);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(board ?? "");
  const [error, setError] = useState("");
  return (
    <SidebarInset aria-label={gt("Tasks")} className="h-dvh min-w-0 overflow-hidden">
      <WorkspacePageHeader electron className="border-b border-border">
        <h1 className="mr-auto text-sm font-semibold">{gt("Tasks")}</h1>
        {link && (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void window.desktopBridge?.openExternal(link)}
            >
              {gt("Open in browser")}
            </Button>
            {board && (
              <Button variant="outline" size="sm" onClick={() => void navigate({ to: "/tasks" })}>
                {gt("Back to board")}
              </Button>
            )}
          </>
        )}
        {board && !link && !editing && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setDraft(board);
              setError("");
              setEditing(true);
            }}
          >
            {gt("Change board")}
          </Button>
        )}
      </WorkspacePageHeader>
      {link ? (
        <BoardView key={link} url={link} />
      ) : !board || editing ? (
        <form
          className="mx-auto grid w-full max-w-lg gap-4 px-6 py-8"
          onSubmit={(event) => {
            event.preventDefault();
            const url = linearBoardUrl(draft);
            if (!url) {
              setError(gt("Paste an HTTPS board link from linear.app."));
              return;
            }
            try {
              save(url);
              setError("");
              setEditing(false);
            } catch {
              setError(gt("Could not save the board on this device."));
            }
          }}
        >
          <label className="grid gap-1.5 text-sm font-medium">
            {gt("Linear board URL")}
            <Input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="https://linear.app/…"
              autoFocus
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="flex gap-2">
            <Button type="submit">{gt("Save and open")}</Button>
            {board && (
              <Button type="button" variant="outline" onClick={() => setEditing(false)}>
                {gt("Cancel")}
              </Button>
            )}
          </div>
        </form>
      ) : (
        <BoardView key={board} url={board} />
      )}
    </SidebarInset>
  );
}

function BoardView({ url }: { url: string }) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <div role="alert" className="m-auto grid justify-items-center gap-3">
        {gt("Could not load the board.")}
        <Button variant="outline" onClick={() => setFailed(false)}>
          {gt("Retry")}
        </Button>
      </div>
    );
  return (
    <webview
      ref={(view) => {
        if (!view) return;
        const onFail = (event: Event) => {
          const failure = event as Event & { isMainFrame: boolean; errorCode: number };
          if (failure.isMainFrame && failure.errorCode !== -3) setFailed(true);
        };
        const onCrash = () => setFailed(true);
        view.addEventListener("did-fail-load", onFail);
        view.addEventListener("render-process-gone", onCrash);
        return () => {
          view.removeEventListener("did-fail-load", onFail);
          view.removeEventListener("render-process-gone", onCrash);
        };
      }}
      aria-label={gt("Tasks")}
      partition={TASKS_PARTITION}
      src={url}
      // React omits boolean values for Electron webview attributes.
      {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
      className="min-h-0 flex-1"
    />
  );
}
