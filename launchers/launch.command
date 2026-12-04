#!/bin/bash
# macOS launcher. Lives at the stick root. Runs the app in place; copies nothing.
ROOT="$(cd "$(dirname "$0")" && pwd)"
ARCH="$(uname -m)"; [ "$ARCH" = "x86_64" ] && ARCH="x64"
export FIELDSTICK_ROOT="$ROOT"
exec "$ROOT/app/mac-$ARCH/FieldStick.app/Contents/MacOS/FieldStick" "$@"
