import { activePeople } from "@t3tools/client-runtime/state/people";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";

import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { useEnvironmentPeople } from "../../state/people";
import { SettingsSection } from "./components/SettingsSection";

/** Who the owner added to the environment, read-only. Hidden while it has no people. */
export function EnvironmentPeopleSection(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const people = useEnvironmentPeople(props.environmentId);
  const members = activePeople(people);
  if (members.length === 0) return null;
  return (
    <SettingsSection title={gt`People`}>
      {members.map((person) => (
        <ListRowLayout
          key={person.personId}
          icon="person.crop.circle"
          label={person.name}
          {...(person.personId === people?.selfPersonId
            ? { detail: gt({ context: "marks the viewer in a list of people" })`You` }
            : {})}
        />
      ))}
    </SettingsSection>
  );
}
