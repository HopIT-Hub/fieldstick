#!/bin/bash
# Sign (and optionally notarize) a CI-built FieldStick.app on Matt's Mac (ADR 0009).
# Usage: tools/sign-mac.sh <FieldStick-*-mac.zip | FieldStick.app> [--notarize]
# Signing uses the Developer ID identity in the login keychain; notarizing uses the
# existing notarytool keychain profile. No certificate or password ever leaves the keychain.
set -euo pipefail

IDENTITY="${SIGN_IDENTITY:-Developer ID Application: Hop Holdings Ltd}"
NOTARY_PROFILE="${NOTARY_PROFILE:-skootr-notary}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
ENT="$REPO/build/entitlements.mac.plist"
IN="$(cd "$(dirname "${1:?usage: sign-mac.sh <zip|app> [--notarize]}")" && pwd)/$(basename "$1")"
NOTARIZE="${2:-}"

OUT="$(mktemp -d)/signed"
mkdir -p "$OUT"
if [[ "$IN" == *.zip ]]; then ditto -x -k "$IN" "$OUT"; else ditto "$IN" "$OUT/$(basename "$IN")"; fi
APP="$(find "$OUT" -maxdepth 2 -name '*.app' -type d | head -1)"
[ -n "$APP" ] || { echo "no .app found in $IN" >&2; exit 1; }

# Sign every nested Mach-O (frameworks, helpers, node-pty's pty.node and spawn-helper) inside-out.
# Run from the repo so node resolves @electron/osx-sign from its node_modules.
cd "$REPO"
node -e '
const { signAsync } = require("@electron/osx-sign");
signAsync({
  app: process.argv[1], identity: process.argv[2], platform: "darwin", type: "distribution",
  optionsForFile: () => ({ hardenedRuntime: true, entitlements: process.argv[3] }),
}).then(() => console.log("signed"), (e) => { console.error(e.message); process.exit(1); });
' "$APP" "$IDENTITY" "$ENT"

codesign --verify --deep --strict --verbose=2 "$APP"

if [ "$NOTARIZE" = "--notarize" ]; then
  ZIP="$OUT/notarize.zip"
  ditto -c -k --keepParent "$APP" "$ZIP"
  xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$APP"
  rm -f "$ZIP"
  spctl -a -vvv -t exec "$APP"
fi

FINAL="$(dirname "$APP")/$(basename "$APP" .app)-signed-mac.zip"
ditto -c -k --keepParent "$APP" "$FINAL"
echo "Signed app: $APP"
echo "Zip for the stick: $FINAL"
