import { otherPersonBadge } from "@t3tools/client-runtime/state/people";
import type { EnvironmentId, PersonId } from "@t3tools/contracts";
import { Text } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useOwnerName } from "../../state/help.ts";
import { useEnvironmentPeople } from "../../state/people.ts";
import { useTheme } from "../../ui/theme.ts";

/** apps/mobile's MessageSenderName: who typed a message, when it was not the viewer. */
export function MessageSenderName(props: {
  readonly environmentId: EnvironmentId;
  readonly personId: PersonId | undefined;
}) {
  const theme = useTheme();
  const m = useMessages();
  const people = useEnvironmentPeople(props.environmentId);
  const ownerName = useOwnerName(props.environmentId);
  const sender = otherPersonBadge(props.personId, people, ownerName, m);
  if (sender === null) return null;
  return (
    <Text
      fontSize={11}
      fontWeight="medium"
      color={theme.muted}
      numberOfLines={1}
      iosRenderer="label"
      layout={{ marginRight: 4 }}
    >
      {sender.name}
    </Text>
  );
}
