// SPDX-FileCopyrightText: 2026 Jiri Vyskocil
// SPDX-License-Identifier: GPL-3.0-or-later

const namePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const validName = name => typeof name === 'string' && namePattern.test(name);
const validAccess = targets => Array.isArray(targets) &&
    targets.every(name => name === '*' || validName(name));

// Only present grants we can show in full. Request labels are untrusted free text.
export function pendingRequests(rows) {
    return rows.filter(r => r.status === 'pending' && r.expires_at * 1000 > Date.now() &&
        validName(r.client_id) && typeof r.request_id === 'string' &&
        /^[A-Za-z0-9_-]{1,64}$/.test(r.request_id) && validAccess(r.targets));
}

export function accessText(row) {
    if (row.allow_all || row.targets.includes('*'))
        return 'All targets and gateway administration (*)';
    return row.targets.join(', ') || 'No targets';
}

// The gateway grants named targets only: no wildcard, and never administration.
export const canApprove = row => row.targets.length > 0 && !row.targets.includes('*');

export function targetState(target) {
    if (target.enabled === false)
        return 'disabled';
    if (target.awaiting_factor)
        return 'needs 2FA';
    return target.state;
}

// Only multi-job routes publish this key, even when there is no shared job.
export function isSlurm(target) {
    return Object.hasOwn(target, 'shared_job_id');
}

export function targetActions(target) {
    if (target.enabled === false)
        return [['Enable', 'target-enable']];
    const connected = target.state === 'connected';
    const actions = [];
    if (!isSlurm(target)) {
        actions.push(connected ? ['Refresh', 'target-refresh'] : ['Connect', 'target-connect']);
        actions.push(['Stop', 'target-stop']);
    } else if (connected) {
        actions.push(target.shared_job_id
            ? ['Refresh', 'target-refresh'] : ['Start Shared', 'target-shared']);
        actions.push(['Detach', 'target-stop']);
    } else if (!target.awaiting_factor) {
        actions.push(['Open Route', 'target-open']);
    }
    if (target.enabled === true)
        actions.push(['Disable', 'target-disable']);
    return actions;
}

function jobState(job) {
    if (job.state === 'submission_unknown')
        return 'submission unknown';
    return ['submitting', 'pending', 'starting', 'ready', 'stopping', 'terminal'].includes(job.state)
        ? job.state : 'unknown';
}

export function jobLabels(jobs) {
    return jobs.filter(job => validName(job.target) && job.state !== 'terminal').map(job => {
        const privateLabel = validName(job.owner) ? `private: ${job.owner}` : 'private';
        const owner = job.kind === 'shared' ? 'shared' : privateLabel;
        const id = /^[0-9]+$/.test(job.slurm_job_id) ? ` #${job.slurm_job_id}` : '';
        return `${job.target}${id} · ${owner} · ${jobState(job)}`;
    });
}

export async function decide(commands, row, action) {
    // Another UI may have decided while our dialog was open. Never retry a verdict.
    const {pending} = await commands.ctl('enrollments');
    const fresh = pendingRequests(pending).find(r => r.request_id === row.request_id);
    if (!fresh || fresh.client_id !== row.client_id || fresh.source !== row.source ||
        fresh.created_at !== row.created_at || fresh.targets.join() !== row.targets.join())
        throw new Error('Enrollment changed or expired. Refresh the menu.');

    const approved = action === 'approve';
    const grant = approved ? ['--access-target', row.targets.join()] : [];
    const result = await commands.ctl(action, ...grant, '--', row.request_id);
    if (result.request_id !== row.request_id || result.status !== (approved ? 'approved' : 'denied') ||
        (approved && (result.client_id !== row.client_id || result.targets.join() !== row.targets.join())))
        throw new Error('Unexpected enrollment response.');
}

const lists = {
    targets: ['status', rows => rows.filter(t => validName(t.name))],
    clients: ['clients', rows => rows.filter(c => validName(c.name) && validAccess(c.targets))],
    pending: ['enrollments', pendingRequests],
};

/** Each read updates its own section. A mutation invalidates older replies. */
export class Gateway {
    #commands;
    #render;
    #reads = new Map();
    #busy = new Set();

    constructor(commands, render) {
        this.#commands = commands;
        this.#render = render;
    }

    refresh(details) {
        this.#read('service', () => this.#commands.service());
        if (details) {
            for (const [key, [cmd, select]] of Object.entries(lists))
                this.#read(key, async () => select((await this.#commands.ctl(cmd))[key]));
        }
    }

    // Unlike status, job-list can poll the scheduler. Only ask on demand.
    refreshJobs() {
        this.#read('jobs', async () => jobLabels((await this.#commands.ctl('job-list')).jobs));
    }

    async #read(key, load) {
        if (this.#reads.has(key))
            return;
        const read = load();
        this.#reads.set(key, read);
        const value = await read.catch(() => null);
        if (this.#reads.get(key) === read) {
            this.#reads.delete(key);
            this.#render(key, value);
        }
    }

    async run(key, action, notify) {
        if (this.#busy.has(key)) {
            notify('An action is already running.');
            return;
        }
        this.#busy.add(key);
        try {
            const result = await action(this.#commands);
            if (!this.#commands)
                return;
            if (result?.awaiting_factor)
                notify('A second factor is required. Use gatewayctl with --2fa.');
            else if (result?.settings_conflict)
                notify('A shared job already exists with different settings. It was not replaced.');
            else if (result?.job)
                notify(`Shared job: ${jobState(result.job)}.`);
        } catch (error) {
            if (this.#commands)
                notify(`Outcome unknown. ${error.message} Check the current state before retrying.`);
        } finally {
            this.#busy.delete(key);
            if (this.#commands) {
                // The read-only jobs snapshot is requested by its submenu, not refresh().
                for (const list of ['service', ...Object.keys(lists)])
                    this.#reads.delete(list);
                this.refresh(true);
            }
        }
    }

    destroy() {
        this.#reads.clear();
        this.#commands.destroy();
        this.#commands = null;
    }
}
