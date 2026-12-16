#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Jiri Vyskocil
# SPDX-License-Identifier: GPL-3.0-or-later
set -eu

tests=$(cd "$(dirname "$0")" && pwd)
home=$(mktemp -d)
trap 'rm -rf -- "$home"' EXIT
mkdir -m 700 "$home/runtime"
for command in systemctl computeMCP-gatewayctl; do
    install -Dm755 "$tests/fakes/control" "$home/.local/bin/$command"
done

# Let the inner shell point both buses at the disposable session bus.
# shellcheck disable=SC2016
if ! env -i HOME="$home" USER="$(id -un)" PATH="$home/.local/bin:/usr/bin:/bin" \
    XDG_RUNTIME_DIR="$home/runtime" LANG=C.UTF-8 LIBGL_ALWAYS_SOFTWARE=1 \
    timeout --kill-after=3s 30s dbus-run-session -- sh -c \
        'export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"; exec "$@"' sh \
        gnome-shell-test-tool --headless --disable-animations \
        --extension "${1:?Pass the packaged extension ZIP}" "$tests/smoke.js" \
        >"$home/shell.log" 2>&1 || ! grep -Fxq 'computeMCP smoke passed' "$home/shell.log" ||
        grep -q 'JS ERROR:' "$home/shell.log"; then
    cat "$home/shell.log" >&2
    exit 1
fi
echo 'computeMCP smoke passed'
