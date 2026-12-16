// SPDX-FileCopyrightText: 2026 Jiri Vyskocil
// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

import {Commands} from '../extension/commands.js';

function assert(ok, message) {
    if (!ok)
        throw new Error(message);
}

async function rejects(promise, message) {
    try {
        await promise;
    } catch (error) {
        assert(error.message === message, 'Unexpected or unsanitized error');
        return;
    }
    throw new Error('Expected command failure');
}

const home = GLib.dir_make_tmp('computemcp-shell-test-XXXXXX');
const pipx = home + '/.local/bin';
const systemctl = home + '/systemctl';
const gatewayctl = pipx + '/computeMCP-gatewayctl';
const marker = home + '/waiting';

async function assertChildExited() {
    const [, content] = GLib.file_get_contents(marker);
    const pid = new TextDecoder().decode(content).trim();
    assert(/^[0-9]+$/.test(pid), 'Expected a child PID');
    const alive = () => GLib.file_test('/proc/' + pid, GLib.FileTest.EXISTS);
    for (let i = 0; i < 100 && alive(); i++)
        await new Promise(resolve => setTimeout(resolve, 10));
    assert(!alive(), 'Cancelled process still running');
}

function fake(path, body) {
    GLib.file_set_contents(path, '#!/usr/bin/python3\n' + body);
    assert(GLib.chmod(path, 0o700) === 0, 'Cannot make command executable');
}

GLib.setenv('HOME', home, true);
GLib.setenv('PATH', home, true);
GLib.setenv('COMPUTEMCP_TOKEN', 'must-not-be-passed', true);
GLib.setenv('COMPUTEMCP_GATEWAY', 'must-not-be-passed', true);
assert(GLib.get_home_dir() === home, 'Test HOME must be isolated');
GLib.mkdir_with_parents(pipx, 0o700);
const commands = new Commands(3_000);
const impatient = new Commands(200);
try {
    fake(systemctl, `
import sys
_, user, action, *options, unit = sys.argv
assert user == '--user' and unit == 'compute-mcp-gateway.service'
if action == 'show':
    assert options == ['--property=ActiveState', '--value']
    print('active')
else:
    assert action in ['start', 'stop', 'restart'] and not options
`);
    fake(gatewayctl, `
import json, os, sys, time
assert 'COMPUTEMCP_TOKEN' not in os.environ and 'COMPUTEMCP_GATEWAY' not in os.environ
assert not sys.stdin.read()
_, flag, cmd, *args = sys.argv
assert flag == '--json'
if cmd == 'fail':
    print('untrusted error text', file=sys.stderr)
    sys.exit(1)
elif cmd == 'malformed':
    print('untrusted response')
elif cmd == 'large':
    print(json.dumps('x' * 1024 * 1024))
elif cmd == 'hang':
    with open(os.path.join(os.environ['HOME'], 'waiting'), 'w') as f:
        print(os.getpid(), file=f)
    time.sleep(10)
else:
    print(json.dumps([cmd, *args]))
`);

    assert(await commands.service() === 'active', 'Service state');
    for (const action of ['start', 'stop', 'restart'])
        await commands.manage(action);
    await rejects(commands.manage('reload'), 'Unknown service action.');

    const argv = ['target-connect', '--', '-option; printf bad'];
    const result = await commands.ctl(...argv);
    assert(JSON.stringify(result) === JSON.stringify(argv), 'Arguments must stay literal');
    await rejects(commands.ctl('malformed'), 'Invalid gateway response.');
    await rejects(commands.ctl('fail'), 'Command failed.');
    await rejects(commands.ctl('large'), 'Command response too large.');

    let ticked = false;
    setTimeout(() => (ticked = true), 10);
    await rejects(impatient.ctl('hang'), 'Command timed out.');
    assert(ticked, 'The main loop must keep running while a command hangs');
    await assertChildExited();
    GLib.unlink(marker);
    const pending = rejects(commands.ctl('hang'), 'Command cancelled.');
    for (let i = 0; i < 100 && !GLib.file_test(marker, GLib.FileTest.EXISTS); i++)
        await new Promise(resolve => setTimeout(resolve, 10));
    assert(GLib.file_test(marker, GLib.FileTest.EXISTS), 'Child did not start');
    commands.destroy();
    await pending;
    await assertChildExited();
    await rejects(commands.service(), 'Could not launch the command.');
    GLib.unlink(gatewayctl);
    await rejects(impatient.ctl('status'), 'Could not launch the command.');
    print('Command transport tests passed');
} finally {
    commands.destroy();
    impatient.destroy();
    for (const file of [gatewayctl, systemctl, marker])
        GLib.unlink(file);
    for (const dir of [pipx, home + '/.local', home])
        GLib.rmdir(dir);
}
