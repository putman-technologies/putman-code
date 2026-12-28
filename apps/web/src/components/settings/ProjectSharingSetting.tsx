import { useAtomValue } from "@effect/atom-react";
import { activePeople } from "@t3tools/client-runtime/state/people";
import type { EnvironmentId, PersonSummary, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { UsersIcon } from "lucide-react";
import type { ReactNode } from "react";

import { peopleEnvironment, useEnvironmentPeople } from "~/state/people";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { reportPeopleFailure } from "./PeopleSettings";
import { SettingsRow } from "./settingsLayout";

/** Who besides the owner sees one checkout. Shown only to the owner, once there are people. */
export function ProjectSharingSetting({
  environmentId,
  projectId,
  description,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly description: ReactNode;
}) {
  const gt = useGT();
  const people = activePeople(useEnvironmentPeople(environmentId));
  const canShare = useAtomValue(peopleEnvironment.mutate.permissionAtom(environmentId));
  const mutate = useAtomCommand(peopleEnvironment.mutate, { reportFailure: false });
  if (!canShare || people.length === 0) return null;
  const sharedWith = people.filter((person) => person.sharedProjectIds?.includes(projectId));
  const toggle = async (person: PersonSummary, shared: boolean) => {
    const result = await mutate({
      environmentId,
      input: { operation: shared ? "share" : "unshare", personId: person.personId, projectId },
    });
    reportPeopleFailure(
      result,
      shared ? gt`Could not share the project` : gt`Could not stop sharing the project`,
    );
  };
  return (
    <SettingsRow
      title={gt`Shared with`}
      description={description}
      control={
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="sm"
                variant="outline"
                className="max-w-64"
                aria-label={gt`Shared with`}
              />
            }
          >
            <UsersIcon aria-hidden />
            <span className="min-w-0 truncate">
              {sharedWith.length === 0
                ? gt`Only you`
                : sharedWith.map((person) => person.name).join(", ")}
            </span>
          </MenuTrigger>
          <MenuPopup align="end" className="max-h-80">
            {people.map((person) => (
              <MenuCheckboxItem
                key={person.personId}
                checked={sharedWith.includes(person)}
                closeOnClick={false}
                onCheckedChange={(checked) => void toggle(person, checked)}
              >
                <span className="truncate" dir="auto">
                  {person.name}
                </span>
              </MenuCheckboxItem>
            ))}
          </MenuPopup>
        </Menu>
      }
    />
  );
}
