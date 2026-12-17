// SPDX-FileCopyrightText: 2026 Jiri Vyskocil
// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const UUID = 'computemcp-gateway@electric-sheeple.github.io';
const home = GLib.get_home_dir();
const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const button = () => Main.panel.statusArea[UUID];

async function until(condition, message) {
    for (let i = 0; i < 80; i++) {
        if (condition())
            return;
        await wait(25);
    }
    throw new Error(message);
}

function item(menu, text) {
    return menu.box.get_children().find(row => row.label?.text?.includes(text));
}

async function openDialog(menu, title, entry, action) {
    menu.open();
    const section = item(menu, title).menu;
    await until(() => item(section, entry), title + ' did not load');
    section.open(false);
    item(section, entry).activate(null);
    const control = Main.layoutManager.modalDialogGroup.get_children()
        .filter(d => d.visible)
        .flatMap(d => d.buttonLayout.get_children())
        .find(b => b.label === action);
    if (!control || menu.isOpen || Main.modalCount !== 1)
        throw new Error(action + ' dialog did not replace the menu: ' + Main.modalCount);
    return control;
}

export async function run() {
    await until(button, 'Panel button missing');
    Main.overview.hide();
    await until(() => Main.modalCount === 0, 'Shell still has a grab');
    const {menu} = button();
    menu.open();
    await until(() => item(menu, 'Gateway · active'), 'Gateway state missing');
    const gateway = item(menu, 'Gateway');
    gateway.menu.open(false);
    item(gateway.menu, 'Reload').activate(null);
    await until(() => exists(home + '/reload'), 'Reload did not run');

    menu.open();
    const jobs = item(menu, 'Slurm Jobs');
    await until(() => jobs.visible, 'Slurm section missing');
    if (exists(home + '/job-list'))
        throw new Error('Opening the panel polled the scheduler');
    jobs.menu.open(false);
    await until(() => item(jobs.menu, 'cluster.busy #321 · shared · pending'), 'Missing Slurm job');
    menu.close();

    for (const [title, entry, action, command] of [
        ['Targets', 'example-target', 'Disable', 'target-disable'],
        ['Targets', 'cluster.cpu · route disconnected', 'Open Route', 'target-open'],
        ['Targets', 'cluster.gpu · route connected', 'Start Shared', 'target-shared'],
        ['Targets', 'cluster.busy · route connected', 'Detach', 'target-stop'],
        ['Enrollments', 'example-request', 'Approve', 'approve'],
        ['Clients', 'example-client', 'Revoke', 'client-revoke'],
    ]) {
        const control = await openDialog(menu, title, entry, action);
        control.emit('clicked', 1);
        if (Main.modalCount !== 0)
            throw new Error(action + ' left a grab behind');
        await until(() => exists(home + '/' + command), action + ' did not run');
    }

    await openDialog(menu, 'Gateway', 'Restart', 'Restart');
    // Let Shell finish laying out the popup before destroying the panel button.
    await wait(100);
    Main.extensionManager.disableExtension(UUID);
    await until(() => !button() && Main.modalCount === 0, 'Button or dialog survived disable');
    GLib.file_set_contents(home + '/hang', '');
    Main.extensionManager.enableExtension(UUID);
    await until(() => button()?.has_allocation(), 'Panel button missing after re-enable');
    const fresh = button().menu;
    fresh.open();
    await until(() => exists(home + '/waiting'), 'The slow request never started');
    const [, content] = GLib.file_get_contents(home + '/waiting');
    const pid = new TextDecoder().decode(content);
    fresh.close();
    await wait(100);
    if (fresh.isOpen || Main.modalCount !== 0)
        throw new Error('Menu still open or holding a grab during slow refresh');
    if (!exists('/proc/' + pid))
        throw new Error('Fake CLI was not still in flight');
    Main.extensionManager.disableExtension(UUID);
    await until(() => !button() && !exists('/proc/' + pid), 'Leaked panel button or CLI');
    print('computeMCP smoke passed');
}
