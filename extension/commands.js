// SPDX-FileCopyrightText: 2026 Jiri Vyskocil
// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const UNIT = 'compute-mcp-gateway.service';
const MAX_RESPONSE = 512 * 1024;
const READ_MS = 8_000;
const WRITE_MS = 30_000;
const SYSTEMD_MS = 120_000;
const PROVISION_MS = 20 * 60_000;

/** One instance per enable cycle. The operator token stays in gatewayctl. */
export class Commands {
    #launcher;
    #pending = new Set();
    #timeoutCap;

    constructor(timeoutCap = Infinity) {
        this.#timeoutCap = timeoutCap;
        const flags = Gio.SubprocessFlags;
        this.#launcher = new Gio.SubprocessLauncher({
            flags: flags.STDOUT_PIPE | flags.STDERR_SILENCE | flags.SEARCH_PATH_FROM_ENVP,
        });
        const pipx = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin']);
        const path = [pipx, GLib.getenv('PATH')].filter(Boolean).join(':');
        this.#launcher.setenv('PATH', path, true);
        this.#launcher.unsetenv('COMPUTEMCP_TOKEN');
        this.#launcher.unsetenv('COMPUTEMCP_GATEWAY');
    }

    async service() {
        const args = ['systemctl', '--user', 'show', '--property=ActiveState', '--value', UNIT];
        return (await this.#run(args, READ_MS)).trim();
    }

    async manage(action) {
        if (!['start', 'stop', 'restart'].includes(action))
            throw new Error('Unknown service action.');
        await this.#run(['systemctl', '--user', action, UNIT], SYSTEMD_MS);
    }

    async ctl(command, ...args) {
        let timeout = WRITE_MS;
        if (['status', 'clients', 'enrollments', 'job-list'].includes(command))
            timeout = READ_MS;
        else if (['target-connect', 'target-refresh', 'target-open', 'target-shared'].includes(command))
            timeout = PROVISION_MS;

        const output = await this.#run(['computeMCP-gatewayctl', '--json', command, ...args], timeout);
        try {
            return JSON.parse(output);
        } catch {
            throw new Error('Invalid gateway response.');
        }
    }

    destroy() {
        this.#launcher = null;
        for (const cancel of this.#pending)
            cancel();
    }

    async #run(argv, timeout) {
        let child;
        try {
            child = this.#launcher.spawnv(argv);
        } catch {
            throw new Error('Could not launch the command.');
        }

        const cancellable = new Gio.Cancellable();
        const cancel = () => {
            clearTimeout(timer);
            cancellable.cancel();
            // Cancelling communication alone leaves a hanging subprocess alive.
            child.force_exit();
        };
        const timer = setTimeout(cancel, Math.min(timeout, this.#timeoutCap));
        this.#pending.add(cancel);
        try {
            const output = await new Promise((resolve, reject) => {
                child.communicate_async(null, cancellable, (proc, result) => {
                    try {
                        const [, stdout] = proc.communicate_finish(result);
                        resolve(stdout);
                    } catch {
                        reject(new Error('Could not read the command response.'));
                    }
                });
            });
            if (!child.get_successful())
                throw new Error('Command failed.');
            if (output.get_size() > MAX_RESPONSE)
                throw new Error('Command response too large.');
            return new TextDecoder().decode(output.get_data());
        } catch (error) {
            if (cancellable.is_cancelled())
                throw new Error(this.#launcher ? 'Command timed out.' : 'Command cancelled.');
            throw error;
        } finally {
            clearTimeout(timer);
            this.#pending.delete(cancel);
        }
    }
}
