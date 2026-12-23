import { QrCode } from "@t3tools/shared/qrCode";
import { memo } from "react";
import Svg, { Path, Rect } from "react-native-svg";

const MARGIN = 2;

/** One path of dark runs, row by row, so a large code stays a single native view. */
function qrPath(qr: ReturnType<typeof QrCode.encodeText>) {
  const commands: string[] = [];
  for (let y = 0; y < qr.size; y += 1) {
    let start = -1;
    for (let x = 0; x <= qr.size; x += 1) {
      const dark = x < qr.size && qr.getModule(x, y);
      if (dark && start === -1) start = x;
      if (!dark && start !== -1) {
        commands.push(`M${start + MARGIN} ${y + MARGIN}h${x - start}v1H${start + MARGIN}z`);
        start = -1;
      }
    }
  }
  return commands.join("");
}

/** The otpauth:// link as a QR code, for an authenticator app on another device. */
export const TotpQrCode = memo(function TotpQrCode(props: {
  readonly value: string;
  readonly size: number;
  readonly label: string;
}) {
  const qr = QrCode.encodeText(props.value, QrCode.Ecc.MEDIUM);
  const box = qr.size + MARGIN * 2;
  return (
    <Svg
      width={props.size}
      height={props.size}
      viewBox={`0 0 ${box} ${box}`}
      accessibilityRole="image"
      accessibilityLabel={props.label}
    >
      <Rect width={box} height={box} fill="#fff" />
      <Path d={qrPath(qr)} fill="#000" />
    </Svg>
  );
});
