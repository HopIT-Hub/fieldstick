#!/bin/sh
# Linux launcher. Run it with: sh /path/to/launch.sh (the stick may lack exec bits).
# A noexec mount blocks the app binary itself; remount with exec in that case.
ROOT="$(cd "$(dirname "$0")" && pwd)"
case "$(uname -m)" in x86_64) ARCH=x64;; aarch64) ARCH=arm64;; *) ARCH="$(uname -m)";; esac
export FIELDSTICK_ROOT="$ROOT"
# Point every per-user write at the stick before Chromium's helper processes start.
export HOME="$ROOT/home" XDG_CONFIG_HOME="$ROOT/home/xdg/config" XDG_DATA_HOME="$ROOT/home/xdg/data" \
  XDG_STATE_HOME="$ROOT/home/xdg/state" XDG_CACHE_HOME="$ROOT/home/xdg/cache" \
  MESA_SHADER_CACHE_DIR="$ROOT/home/xdg/cache/mesa" __GL_SHADER_DISK_CACHE_PATH="$ROOT/home/xdg/cache/nv"
mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"
BIN="$ROOT/app/linux-$ARCH/fieldstick"
[ -e "$BIN" ] || { echo "FieldStick: no build for linux-$ARCH on this stick" >&2; exit 1; }
# access(X_OK) fails on a noexec mount, so this also catches that case.
[ -x "$BIN" ] || { echo "FieldStick: cannot run $BIN; the stick is mounted noexec or lost exec bits. Remount with exec." >&2; exit 126; }
# Chromium's setuid helper cannot work from the stick (exFAT drops the setuid bit). Keep the
# sandbox when unprivileged user namespaces work; otherwise fall back to --no-sandbox.
SANDBOX=""
if ! unshare -Ur true 2>/dev/null; then
  echo "FieldStick: user namespaces unavailable, starting without the Chromium sandbox" >&2
  SANDBOX="--no-sandbox"
fi
exec "$BIN" $SANDBOX "$@"
