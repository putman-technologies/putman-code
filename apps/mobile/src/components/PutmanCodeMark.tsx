import type { ColorValue } from "react-native";
import Svg, {
  ClipPath,
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);
const ThemedRect = withUniwind(Rect);

// The app icon's P and cursor (assets/putman/putmancode-mark.svg), scaled from its 824-unit tile.
const GLYPH_PATH = "M7.63 19.22V5.01H12A4.37 4.37 0 0 1 12 13.75H7.63";

/** The PutmanCode P with its cursor in one color, for icon rows. */
export function PutmanCodeMark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg
      accessibilityLabel="PutmanCode"
      height={props.height}
      width={props.height}
      viewBox="0 0 24 24"
    >
      <ThemedPath
        d={GLYPH_PATH}
        color={props.color}
        colorClassName={props.colorClassName}
        fill="none"
        stroke="currentColor"
        strokeWidth={3.26}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <ThemedRect
        x={13.28}
        y={17.59}
        width={4.54}
        height={1.63}
        rx={0.47}
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}

/** The full-color app icon tile, as on the home screen and the Mac. */
export function PutmanCodeTile(props: { readonly size: number }) {
  return (
    <Svg accessibilityLabel="PutmanCode" height={props.size} width={props.size} viewBox="0 0 24 24">
      <Defs>
        <LinearGradient id="pc-tile-bg" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#16295f" />
          <Stop offset="1" stopColor="#060d27" />
        </LinearGradient>
        <RadialGradient id="pc-tile-glow" cx="5.8" cy="3.8" r="18" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor="#2f6bff" stopOpacity={0.45} />
          <Stop offset="1" stopColor="#2f6bff" stopOpacity={0} />
        </RadialGradient>
        <LinearGradient id="pc-tile-glyph" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#ffffff" />
          <Stop offset="1" stopColor="#d6e2ff" />
        </LinearGradient>
        <LinearGradient id="pc-tile-cursor" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#5aa2ff" />
          <Stop offset="1" stopColor="#1f66ff" />
        </LinearGradient>
        <ClipPath id="pc-tile-body">
          <Rect width={24} height={24} rx={5.39} />
        </ClipPath>
      </Defs>
      <Rect width={24} height={24} rx={5.39} fill="url(#pc-tile-bg)" />
      <Rect width={24} height={24} fill="url(#pc-tile-glow)" clipPath="url(#pc-tile-body)" />
      <Path
        d={GLYPH_PATH}
        fill="none"
        stroke="url(#pc-tile-glyph)"
        strokeWidth={3.26}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Rect x={13.28} y={17.59} width={4.54} height={1.63} rx={0.47} fill="url(#pc-tile-cursor)" />
    </Svg>
  );
}
