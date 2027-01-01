import { initialsOf } from "@t3tools/client-runtime/account-initials";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useOwnerName } from "~/state/help";
import { useEnvironmentPeople } from "~/state/people";
import { projectPeopleRows } from "./people.logic";
import { StatusPanelParts } from "./StatusPanelParts";

/** Who shares the thread's project. Absent on a server without people or a project nobody shares. */
export function StatusPeopleCard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const people = useEnvironmentPeople(props.environmentId);
  const ownerName = useOwnerName(props.environmentId);
  const accountName = useClientSettings((settings) => settings.accountDisplayName.trim());
  const rows = people === null ? [] : projectPeopleRows(people, props.projectId);
  // The viewer alone is not a shared project.
  if (rows.length < 2) return null;
  return (
    <StatusPanelParts.Section aria-labelledby="status-people-heading">
      <StatusPanelParts.Heading
        id="status-people-heading"
        title={gt`People`}
        detail={gt`shared project`}
      />
      <ul className="flex flex-col gap-1.5">
        {rows.map((row) => {
          const name =
            row.name ??
            (row.role === "owner"
              ? row.self && accountName
                ? accountName
                : ownerName || gt`Owner`
              : gt`Member`);
          const detail =
            row.role === "owner"
              ? row.self
                ? gt`you · owner`
                : gt`owner`
              : row.self
                ? gt`you · member`
                : gt`member`;
          return (
            <li key={row.key} className="flex min-w-0 items-center gap-2.5 px-2 text-sm">
              <span
                aria-hidden
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-3xs font-semibold",
                  row.self
                    ? "bg-primary/12 text-primary ring-1 ring-inset ring-primary/20"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {initialsOf(name, "")}
              </span>
              <span className="min-w-0 flex-1 truncate text-foreground">{name}</span>
              <span className="shrink-0 text-2xs text-muted-foreground">{detail}</span>
            </li>
          );
        })}
      </ul>
    </StatusPanelParts.Section>
  );
}
