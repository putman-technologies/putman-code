import { Image } from "expo-image";
import { memo } from "react";
import { View } from "react-native";

import { getMobileDraftHalftone } from "../../lib/mobileTheme";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const TOP_LEFT_SOURCE = require("../../../assets/putman/draft-halftone-top-left.png");
const BOTTOM_RIGHT_SOURCE = require("../../../assets/putman/draft-halftone-bottom-right.png");

// The Mac's masks at the Mac's dot size (2 px a point), trimmed to their dots. Each is pinned to its
// own corner and the screen clips the rest, so a phone shows the corner of each sweep.
const TOP_LEFT_SIZE = { width: 631, height: 323 } as const;
const BOTTOM_RIGHT_SIZE = { width: 669, height: 438 } as const;

/** PutmanCode: the empty draft's halftone, as on the Mac. Static, behind the content, untouchable. */
export const DraftHalftone = memo(function DraftHalftone(props: { readonly top: number }) {
  const { themeId, themeAppearance } = useAppearancePreferences();
  const halftone = getMobileDraftHalftone(themeId, themeAppearance);
  if (!halftone) return null;
  return (
    <View
      pointerEvents="none"
      className="absolute inset-x-0 bottom-0 overflow-hidden"
      style={{ top: props.top }}
    >
      <Image
        source={TOP_LEFT_SOURCE}
        tintColor={halftone.color}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          opacity: halftone.opacity,
          ...TOP_LEFT_SIZE,
        }}
      />
      <Image
        source={BOTTOM_RIGHT_SOURCE}
        tintColor={halftone.color}
        style={{
          position: "absolute",
          right: 0,
          bottom: 0,
          opacity: halftone.opacity,
          ...BOTTOM_RIGHT_SIZE,
        }}
      />
    </View>
  );
});
