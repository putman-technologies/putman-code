import type { PersonBadge } from "@t3tools/client-runtime/state/people";
import { Text, View } from "nitro-ui-renderer";

import { useTheme } from "./theme.ts";

const SIZE = 16;
const CIRCLE_LAYOUT = {
  width: SIZE,
  height: SIZE,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};

/** apps/mobile's PersonInitials: a person's initials in a small circle. */
export function PersonInitials(props: { readonly person: PersonBadge; readonly opacity?: number }) {
  const theme = useTheme();
  return (
    <View
      layout={CIRCLE_LAYOUT}
      style={{
        background: theme.subtleStrong,
        cornerRadius: SIZE / 2,
        opacity: props.opacity ?? 1,
      }}
    >
      <Text
        fontSize={8}
        fontWeight="semibold"
        color={theme.muted}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {props.person.initials}
      </Text>
    </View>
  );
}
