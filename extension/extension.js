// SPDX-FileCopyrightText: 2026 Jiri Vyskocil
// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {Commands} from './commands.js';
import {Gateway, accessText, decide, targetActions, targetState} from './gateway.js';

const ICON = {
    active: 'network-server-symbolic',
    connected: 'network-transmit-receive-symbolic',
    inactive: 'media-playback-stop-symbolic',
    disconnected: 'network-offline-symbolic',
    disabled: 'changes-prevent-symbolic',
    failed: 'dialog-warning-symbolic',
    'needs 2FA': 'dialog-password-symbolic',
    unknown: 'dialog-question-symbolic',
};

const sections = {
    targets: ['Targets', 'computer-symbolic', 'No targets'],
    pending: ['Enrollments', 'contact-new-symbolic', 'No pending requests'],
    clients: ['Clients', 'system-users-symbolic', 'No clients'],
};

function submenu(menu, label, icon) {
    const item = new PopupMenu.PopupSubMenuMenuItem(label, true);
    item.icon.icon_name = icon;
    menu.addMenuItem(item);
    return item;
}

function placeholder(menu, text) {
    menu.addMenuItem(new PopupMenu.PopupMenuItem(text, {reactive: false, can_focus: false}));
}

export default class ComputeMCP extends Extension {
    enable() {
        this._button = new PanelMenu.Button(0, this.metadata.name);
        this._icon = new St.Icon({style_class: 'system-status-icon', icon_name: ICON.unknown});
        this._button.add_child(this._icon);
        this._gateway = new Gateway(new Commands(), (key, value) => this._update(key, value));
        this._launch = new Gio.Cancellable();

        const {menu} = this._button;
        this._service = submenu(menu, 'Gateway · checking…', ICON.unknown);
        for (const [label, icon] of [
            ['Start', 'media-playback-start-symbolic'],
            ['Reload', 'view-refresh-symbolic'],
            ['Restart', 'system-reboot-symbolic'],
            ['Stop', 'media-playback-stop-symbolic'],
        ]) {
            this._service.menu.addAction(label, () => {
                const action = label.toLowerCase();
                const run = () => this._run('service', c => action === 'reload'
                    ? c.ctl('reload') : c.manage(action));
                if (action === 'stop' || action === 'restart')
                    this._ask(`${label} gateway?`, 'All clients will be disconnected.', [[label, run]]);
                else
                    run();
            }, icon);
        }

        this._lists = {};
        for (const [key, [title, icon]] of Object.entries(sections)) {
            const item = submenu(menu, title, icon);
            this._lists[key] = {item};
            placeholder(item.menu, 'Checking…');
            item.menu.connect('open-state-changed', (_menu, open) => {
                if (!open && this._lists?.[key].deferred)
                    this._fill(key);
            });
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction('Open Configuration Folder', () => this._openFolder(), 'folder-open-symbolic');
        menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._gateway.refresh(true);
        });

        Main.panel.addToStatusArea(this.uuid, this._button);
        this._gateway.refresh(false);
        this._timer = setInterval(() => this._gateway.refresh(menu.isOpen), 30_000);
    }

    disable() {
        clearInterval(this._timer);
        this._launch.cancel();
        this._gateway.destroy();
        this._dialog?.close();
        this._lists = null;
        this._button.destroy();
        this._button = this._service = this._icon = this._gateway = this._launch = null;
    }

    _update(key, value) {
        if (key === 'service') {
            const state = value || 'unknown';
            this._icon.icon_name = ICON[state] ?? 'content-loading-symbolic';
            this._service.icon.icon_name = this._icon.icon_name;
            this._service.label.text = `Gateway · ${state}`;
            this._button.accessible_name = `${this.metadata.name}: ${state}`;
            return;
        }

        const list = this._lists[key];
        // Don't move an actionable row under the pointer during a refresh.
        list.deferred = list.item.menu.isOpen && (list.deferred || list.rows?.length > 0);
        list.rows = value;
        if (!list.deferred)
            this._fill(key);
    }

    _fill(key) {
        const list = this._lists[key];
        const {item, rows} = list;
        const [title, icon, empty] = sections[key];
        list.deferred = false;
        item.label.text = rows ? `${title} (${rows.length})` : `${title} · unavailable`;
        item.menu.removeAll();
        if (!rows?.length) {
            placeholder(item.menu, rows ? empty : 'Gateway or gatewayctl unavailable');
            return;
        }
        for (const row of rows) {
            if (key === 'targets') {
                const state = targetState(row);
                item.menu.addAction(`${row.name} · ${state}`, () => this._target(row),
                    ICON[state] ?? 'content-loading-symbolic');
            } else if (key === 'pending') {
                item.menu.addAction(row.client_id, () => this._request(row), icon);
            } else {
                item.menu.addAction(row.name, () => this._client(row),
                    row.allow_all ? 'security-high-symbolic' : 'avatar-default-symbolic');
            }
        }
    }

    _run(key, action) {
        this._gateway.run(key, action, message => Main.notify(this.metadata.name, message));
    }

    _target(row) {
        const summary = [`${targetState(row)} · ${row.clients} sessions`];
        if (row.enabled === false)
            summary.push('Enable restores existing grants without connecting.');
        else if (row.enabled === true)
            summary.push('Stop requests allocation release. Disable cuts off clients without revoking grants or stopping remote jobs.');
        const actions = targetActions(row).map(label => {
            const command = `target-${label.toLowerCase()}`;
            return [label, () => this._run(`target:${row.name}`, c => c.ctl(command, '--', row.name))];
        });
        this._ask(row.name, summary.join('\n\n'), actions);
    }

    _request(row) {
        const grant = accessText(row);
        const source = /^[a-fA-F0-9:.]+$/.test(row.source) ? row.source : 'unknown';
        const summary = [`Request: ${row.request_id} · From: ${source}`];
        const verdict = action => () =>
            this._run(`request:${row.request_id}`, c => decide(c, row, action));
        const actions = [['Deny', verdict('deny')]];
        if (grant.length <= 280) {
            summary.push(grant);
            actions.push(['Approve', verdict('approve')]);
        } else {
            summary.push('Long access list. Review and approve with gatewayctl.');
        }
        this._ask(`Enroll ${row.client_id}?`, summary.join('\n\n'), actions);
    }

    _client(row) {
        const grant = accessText(row);
        const summary = [grant.length <= 280 ? grant : 'See gatewayctl for all targets.',
            `${row.session_count} sessions · ${row.token_fingerprint}`];
        const actions = [];
        if (row.can_revoke && !row.allow_all && /^sha256:[0-9a-f]{12}$/.test(row.token_fingerprint)) {
            summary.push('Revoking closes this client’s sessions. It must enroll again.');
            actions.push(['Revoke', () => this._run(`client:${row.name}`,
                c => c.ctl('client-revoke', '--fingerprint', row.token_fingerprint, '--', row.name))]);
        }
        this._ask(row.name, summary.join('\n\n'), actions);
    }

    _ask(title, description, actions) {
        this._button.menu.close();
        const dialog = new ModalDialog.ModalDialog({shouldFadeOut: false});
        this._dialog = dialog;
        dialog.connect('destroy', () => {
            this._dialog = null;
        });
        dialog.contentLayout.add_child(new Dialog.MessageDialogContent({title, description}));
        dialog.setButtons([
            {label: actions.length ? 'Cancel' : 'Close', key: Clutter.KEY_Escape, action: () => dialog.close()},
            ...actions.map(([label, run]) => ({
                label,
                action: () => {
                    dialog.close();
                    run();
                },
            })),
        ]);
        if (!dialog.open())
            dialog.destroy();
    }

    _openFolder() {
        const path = GLib.build_filenamev([GLib.get_user_config_dir(), 'computeMCP-gateway']);
        const uri = Gio.File.new_for_path(path).get_uri();
        const context = global.create_app_launch_context(0, -1);
        const cancel = this._launch;
        Gio.AppInfo.launch_default_for_uri_async(uri, context, cancel, (_source, result) => {
            try {
                Gio.AppInfo.launch_default_for_uri_finish(result);
            } catch {
                if (!cancel.is_cancelled())
                    Main.notify(this.metadata.name, 'Could not open the configuration folder.');
            }
        });
    }
}
