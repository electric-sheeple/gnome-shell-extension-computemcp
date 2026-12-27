// SPDX-FileCopyrightText: 2026 Jiri Vyskocil
// SPDX-License-Identifier: GPL-3.0-or-later

import {Gateway, accessText, canApprove, decide, jobLabels, pendingRequests, targetActions, targetState} from '../extension/gateway.js';

function equal(actual, expected) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const pending = {
    request_id: '-review', client_id: 'sample', targets: ['build', 'test'], source: '::1',
    created_at: 123, expires_at: Date.now() / 1000 + 60, status: 'pending',
};
equal(pendingRequests([
    {...pending, status: 'consumed'}, {...pending, expires_at: 0},
    {...pending, targets: ['invisible\u202e']}, {...pending, request_id: '../'},
    {...pending, client_id: 'line\nbreak'}, pending,
]), [pending]);
equal(accessText({targets: ['*']}).includes('administration'), true);
equal(accessText({targets: []}), 'No targets');
equal([['build'], [], ['*'], ['build', '*']].map(targets => canApprove({targets})), [true, false, false, false]);
equal(targetState({enabled: false, state: 'connected'}), 'disabled');
equal(targetState({awaiting_factor: true}), 'needs 2FA');
const disable = ['Disable', 'target-disable'];
const detach = ['Detach', 'target-stop'];
const refresh = ['Refresh', 'target-refresh'];
const stop = ['Stop', 'target-stop'];
equal(targetActions({enabled: false}), [['Enable', 'target-enable']]);
equal(targetActions({state: 'connected', enabled: true}), [refresh, stop, disable]);
equal(targetActions({state: 'disconnected', sharing: 'shared'}), [['Connect', 'target-connect'], stop]);
const route = {shared_job_id: null, enabled: true, state: 'connected'};
equal(targetActions({...route, enabled: false}), [['Enable', 'target-enable']]);
equal(targetActions({...route, state: 'disconnected'}), [['Open Route', 'target-open'], disable]);
equal(targetActions({...route, state: 'disconnected', awaiting_factor: true}), [disable]);
equal(targetActions(route), [['Start Shared', 'target-shared'], detach, disable]);
equal(targetActions({...route, shared_job_id: 'existing'}), [refresh, detach, disable]);
equal(jobLabels([
    {target: 'cluster', kind: 'shared', state: 'pending', slurm_job_id: '413'},
    {target: 'cluster.dev', kind: 'own', state: 'ready', owner: 'worker', slurm_job_id: '502'},
    {target: 'cluster', kind: 'own', state: 'submission_unknown'},
    {target: 'cluster', state: 'terminal'},
    {target: 'bad\nname', state: 'ready'},
]), [
    'cluster #413 · shared · pending',
    'cluster.dev #502 · private: worker · ready',
    'cluster · private · submission unknown',
]);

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
    const grant = action === 'approve' ? ['--access-target', 'build,test'] : [];
    equal(calls, [['enrollments'], [action, ...grant, '--', pending.request_id]]);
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
let jobReads = 0;
const commands = {
    async service() {
        return 'active';
    },
    async ctl(cmd) {
        if (cmd === 'job-list') {
            jobReads++;
            return {jobs: [{target: 'gpu', kind: 'shared', state: 'starting'}]};
        }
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
equal(jobReads, 0);
gateway.refreshJobs();
gateway.refreshJobs();
await tick();
equal(view.jobs, ['gpu · shared · starting']);
equal(jobReads, 1);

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
await gateway.run('gpu', async () => ({job: {state: 'pending'}}), notify);
equal(notes[3], 'Shared job: pending.');
await gateway.run('gpu', async () => ({settings_conflict: true, job: {state: 'ready'}}), notify);
equal(notes[4].includes('different settings'), true);
equal(jobReads, 1);
gateway.destroy();
old.shift()({targets: []});
await tick();
equal(view.targets, [{name: 'new'}]);
print('Gateway state tests passed');
