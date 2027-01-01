import { otherPersonBadge } from "@t3tools/client-runtime/state/people";
import type { EnvironmentId, PersonId } from "@t3tools/contracts";
import { useMessages } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useOwnerName } from "../../state/help";
import { useEnvironmentPeople } from "../../state/people";

/** Who typed a message, above it, where "Sent by Stoke" sits, when it was not the viewer. */
export function MessageSenderName(props: {
  readonly environmentId: EnvironmentId;
  readonly personId: PersonId | undefined;
}) {
  const m = useMessages();
  const people = useEnvironmentPeople(props.environmentId);
  const ownerName = useOwnerName(props.environmentId);
  const sender = otherPersonBadge(props.personId, people, ownerName, m);
  if (sender === null) return null;
  return (
    <Text className="mb-1 pr-1 font-t3-medium text-2xs text-foreground-muted" numberOfLines={1}>
      {sender.name}
    </Text>
  );
}
