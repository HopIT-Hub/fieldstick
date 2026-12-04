#!/bin/sh
# Linux launcher. If the stick is mounted noexec, run: sh /path/to/launch.sh
ROOT="$(cd "$(dirname "$0")" && pwd)"
case "$(uname -m)" in x86_64) ARCH=x64;; aarch64) ARCH=arm64;; *) ARCH="$(uname -m)";; esac
export FIELDSTICK_ROOT="$ROOT"
# Point every per-user write at the stick before Chromium's helper processes start.
export HOME="$ROOT/home" XDG_CONFIG_HOME="$ROOT/home/xdg/config" XDG_DATA_HOME="$ROOT/home/xdg/data" \
  XDG_STATE_HOME="$ROOT/home/xdg/state" XDG_CACHE_HOME="$ROOT/home/xdg/cache" \
  MESA_SHADER_CACHE_DIR="$ROOT/home/xdg/cache/mesa" __GL_SHADER_DISK_CACHE_PATH="$ROOT/home/xdg/cache/nv"
mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"
# Chromium's setuid sandbox helper cannot work from exFAT or a noexec mount.
exec "$ROOT/app/linux-$ARCH/fieldstick" --no-sandbox "$@"
