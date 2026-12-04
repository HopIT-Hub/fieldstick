#!/bin/sh
# Linux launcher. If the stick is mounted noexec, run: sh /path/to/launch.sh
ROOT="$(cd "$(dirname "$0")" && pwd)"
case "$(uname -m)" in x86_64) ARCH=x64;; aarch64) ARCH=arm64;; *) ARCH="$(uname -m)";; esac
export FIELDSTICK_ROOT="$ROOT"
exec "$ROOT/app/linux-$ARCH/fieldstick" "$@"
