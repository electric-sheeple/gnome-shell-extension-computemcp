// SPDX-FileCopyrightText: 2026 Jiri Vyskocil
// SPDX-License-Identifier: GPL-3.0-or-later

import {Gateway, accessText, decide, pendingRequests, targetActions, targetState} from '../extension/gateway.js';

function equal(actual, expected) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const pending = {
    request_id: '-review', client_id: 'sample', targets: ['build'], source: '::1',
    created_at: 123, expires_at: Date.now() / 1000 + 60, status: 'pending',
};
equal(pendingRequests([
    {...pending, status: 'consumed'}, {...pending, expires_at: 0},
    {...pending, targets: ['invisible\u202e']}, {...pending, request_id: '../'},
    {...pending, client_id: 'line\nbreak'}, pending,
]), [pending]);
equal(accessText({targets: ['*']}).includes('administration'), true);
equal(accessText({targets: []}), 'No targets');
equal(targetState({enabled: false, state: 'connected'}), 'disabled');
equal(targetState({awaiting_factor: true}), 'needs 2FA');
equal(targetActions({enabled: false}), ['Enable']);
equal(targetActions({state: 'connected', enabled: true}), ['Refresh', 'Stop', 'Disable']);
equal(targetActions({state: 'disconnected'}), ['Connect', 'Stop']);

for (const action of ['approve', 'deny']) {
    const calls = [];
    let snapshot = pending;
    const commands = {async ctl(...args) {
        calls.push(args);
        if (args[0] === 'enrollments')
            return {pending: [snapshot]};
        return {...pending, status: action === 'approve' ? 'approved' : 'denied'};
    }};
    await decide(commands, pending, action);
    equal(calls, [['enrollments'], [action, '--', pending.request_id]]);
    for (const change of [{targets: ['*']}, {source: 'other'}, {status: 'denied'}, {client_id: 'other'}]) {
        calls.length = 0;
        snapshot = {...pending, ...change};
        const sent = await decide(commands, pending, action).then(() => true, () => false);
        equal(sent, false);
        equal(calls, [['enrollments']]);
    }
}

// A slow list cannot hold back the rest or overwrite a post-action refresh.
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const old = [];
let reads = 0;
const commands = {
    async service() {
        return 'active';
    },
    async ctl(cmd) {
        if (cmd === 'clients')
            throw new Error('unavailable');
        if (cmd === 'enrollments')
            return {pending: [pending]};
        if (++reads !== 2)
            return new Promise(resolve => old.push(resolve));
        return {targets: [{name: 'new'}]};
    },
    destroy() {},
};
const view = {};
const notes = [];
const gateway = new Gateway(commands, (key, rows) => (view[key] = rows));
gateway.refresh(true);
gateway.refresh(true);
await tick();
equal(reads, 1);
equal(view.service, 'active');
equal(view.clients, null);
equal(view.pending, [pending]);
equal(view.targets, undefined);

const notify = message => notes.push(message);
let finish;
const request = gateway.run('build', () => new Promise(resolve => (finish = resolve)), notify);
await gateway.run('build', () => notes.push('duplicate'), notify);
equal(notes.length, 1);
finish({awaiting_factor: true});
await request;
await tick();
equal(notes[1].includes('--2fa'), true);
old.shift()({targets: [{name: 'stale'}]});
await tick();
equal(view.targets, [{name: 'new'}]);

await gateway.run('build', async () => { throw new Error('Timeout.'); }, notify);
equal(notes[2].includes('unknown'), true);
gateway.destroy();
old.shift()({targets: []});
await tick();
equal(view.targets, [{name: 'new'}]);
print('Gateway state tests passed');
