import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { EnvironmentId, PlaybookWorkflow, ProjectId, ThreadId } from "@t3tools/contracts";
import { canRunPlaybookWorkflow, filterPlaybookWorkflows } from "@t3tools/shared/playbook";
import { T, useGT } from "gt-react";
import { BookOpenIcon } from "lucide-react";
import { useState } from "react";

import type { ComposerThreadTarget } from "~/composerDraftStore";
import { usePlaybookLibrary } from "~/state/playbook";
import { textDirection } from "~/textDirection";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSearchInput,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openPlaybookRun } from "./playbookRunStore";

/**
 * Opens the run dialog for a workflow from the composer. The dialog offers this composer as the
 * destination, and nothing is sent until the person sends it.
 */
export function PlaybookComposerButton(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly target: ComposerThreadTarget;
  readonly threadId: ThreadId | null;
}) {
  const gt = useGT();
  const library = usePlaybookLibrary(props.environmentId).data;
  const [query, setQuery] = useState("");
  if (library === null || library.state !== "ready" || library.revision === null) return null;
  const runnable = library.workflows.filter((workflow) =>
    canRunPlaybookWorkflow(workflow, library.access),
  );
  if (runnable.length === 0) return null;

  const shown = filterPlaybookWorkflows(runnable, { query, category: null, statuses: null });
  const favorites =
    query.trim() === ""
      ? library.favorites.flatMap((id) => runnable.find((workflow) => workflow.id === id) ?? [])
      : [];
  const groups = library.categories.flatMap((category) => {
    const items = shown.filter((workflow) => workflow.category === category.id);
    return items.length === 0 ? [] : [{ id: category.id, label: category.title, items }];
  });

  const run = (workflow: PlaybookWorkflow) => {
    const { projectId } = props;
    openPlaybookRun({
      environmentId: props.environmentId,
      workflowId: workflow.id,
      projectId,
      current:
        projectId === null
          ? null
          : {
              environmentId: props.environmentId,
              projectId,
              target: props.target,
              threadId: props.threadId,
            },
    });
  };
  const row = (workflow: PlaybookWorkflow, key: string) => (
    <MenuItem key={key} onClick={() => run(workflow)}>
      <MenuItemLabel dir={textDirection(workflow.title) ?? "auto"}>{workflow.title}</MenuItemLabel>
      <MenuItemDetail>{workflow.id}</MenuItemDetail>
    </MenuItem>
  );

  return (
    <div className="me-2">
      <Menu onOpenChange={(open) => (open ? undefined : setQuery(""))}>
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={gt`Insert a playbook workflow`}
                />
              }
            />
          }
          label={
            <>
              <T>Insert a playbook workflow</T>
            </>
          }
        >
          <BookOpenIcon />
        </SharedTooltipTrigger>
        <MenuPopup align="start" side="top" className="max-w-96" {...composerFloatingLayerProps}>
          <MenuSearchInput
            autoFocus
            render={<MenuPrimitive.Input />}
            dir={textDirection(query) ?? "auto"}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={gt`Search workflows`}
            aria-label={gt`Search workflows`}
          />
          <MenuPrimitive.List>
            {favorites.length > 0 ? (
              <MenuGroup>
                <MenuGroupLabel>{gt`Favorites`}</MenuGroupLabel>
                {favorites.map((workflow) => row(workflow, `favorite:${workflow.id}`))}
              </MenuGroup>
            ) : null}
            {groups.length === 0 ? (
              <MenuItem disabled>
                <T>No workflows match</T>
              </MenuItem>
            ) : null}
            {groups.map((group) => (
              <MenuGroup key={group.id}>
                <MenuGroupLabel>{group.label}</MenuGroupLabel>
                {group.items.map((workflow) => row(workflow, workflow.id))}
              </MenuGroup>
            ))}
          </MenuPrimitive.List>
        </MenuPopup>
      </Menu>
    </div>
  );
}
