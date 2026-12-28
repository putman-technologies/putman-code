import type { PersonBadge } from "@t3tools/client-runtime/state/people";
import { View } from "react-native";

import { AppText as Text } from "./ui/AppText";

/** A person's initials in a small circle, read out as their name. */
export function PersonInitials(props: { readonly person: PersonBadge; readonly size: number }) {
  return (
    <View
      accessible
      accessibilityLabel={props.person.name}
      className="items-center justify-center rounded-full bg-subtle-strong"
      style={{ width: props.size, height: props.size }}
    >
      {/* The circle already follows the text size, so the letters scale with it, not again. */}
      <Text
        allowFontScaling={false}
        className="font-t3-medium text-foreground-muted"
        style={{ fontSize: props.size * 0.5, lineHeight: props.size * 0.6 }}
      >
        {props.person.initials}
      </Text>
    </View>
  );
}
