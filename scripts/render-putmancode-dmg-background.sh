#!/bin/bash
# Render apps/desktop/resources/dmg/putmancode-dmg-background.svg to the 1x and 2x PNGs that
# sign-putmancode-beta-mac.sh lays the disk image out on, with the app's own fonts.
# Needs Chrome or chrome-headless-shell: CHROME=/path/to/chrome scripts/render-putmancode-dmg-background.sh
set -euo pipefail
: "${CHROME:?Set CHROME to a Chrome or chrome-headless-shell binary}"
root=$(cd "$(dirname "$0")/.." && pwd)
art="$root/apps/desktop/resources/dmg"
font() { find "$root/node_modules/.pnpm" -path "*/@fontsource-variable/$1/files/$2" -print -quit; }
newsreader=$(font newsreader newsreader-latin-wght-normal.woff2)
inter=$(font inter inter-latin-wght-normal.woff2)
[[ -n "$newsreader" && -n "$inter" ]] || { echo "install dependencies first (pnpm install)" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
{
  printf '<!doctype html><html><head><style>'
  printf '@font-face{font-family:"Newsreader Variable";src:url("file://%s") format("woff2");font-weight:200 800}' "$newsreader"
  printf '@font-face{font-family:"Inter Variable";src:url("file://%s") format("woff2");font-weight:100 900}' "$inter"
  printf 'html,body{margin:0;background:#0a0909}svg{display:block}</style></head><body>'
  cat "$art/putmancode-dmg-background.svg"
  printf '</body></html>'
} >"$work/page.html"
for scale in 1 2; do
  suffix=$([[ $scale == 2 ]] && echo "@2x" || true)
  "$CHROME" --headless --no-sandbox --hide-scrollbars --window-size=640,440 \
    --force-device-scale-factor="$scale" --virtual-time-budget=2000 \
    --screenshot="$art/putmancode-dmg-background$suffix.png" "file://$work/page.html" 2>/dev/null
done
echo "wrote $art/putmancode-dmg-background.png and @2x"
