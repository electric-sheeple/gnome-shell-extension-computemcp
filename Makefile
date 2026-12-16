# SPDX-FileCopyrightText: 2026 Jiri Vyskocil
# SPDX-License-Identifier: GPL-3.0-or-later

.PHONY: pack test smoke
pack:
	mkdir -p dist
	gnome-extensions pack --force --out-dir=dist --extra-source=commands.js --extra-source=gateway.js --extra-source=../LICENSE extension

test:
	gjs -m tests/commands.js
	gjs -m tests/gateway.js

smoke: pack
	tests/smoke.sh dist/*.shell-extension.zip
