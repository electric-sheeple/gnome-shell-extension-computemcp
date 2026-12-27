# computeMCP Gateway

A GNOME Shell menu for the local computeMCP user service. The panel icon
shows systemd state. Open the menu to refresh targets, pending enrollments
and clients, or jump to the configuration folder.

## Install

1. Install the gateway and `computeMCP-gatewayctl` on the desktop host.
   Use [the access-controls branch](https://github.com/sliwowitz/computeMCP/tree/feat/gateway-access-controls)
   for target enable/disable and client revocation. Install the matching
   CLI and gateway together. The menu detects multi-job Slurm targets from
   gateway status.
2. Check `systemctl --user status compute-mcp-gateway.service` and
   `computeMCP-gatewayctl --json status` as your desktop user. The extension
   looks in `~/.local/bin` and the session PATH. It uses the default
   `$XDG_CONFIG_HOME/computeMCP-gateway` directory (normally under `~/.config`).
   It does not read tokens or use ambient gateway URL/token overrides.
3. Download the **.shell-extension.zip** asset from [Releases](https://github.com/electric-sheeple/gnome-shell-extension-computemcp/releases/latest).
   In the download directory:

   ```sh
   gnome-extensions install --force computemcp-gateway@electric-sheeple.github.io.shell-extension.zip
   # Log out and back in, then:
   gnome-extensions enable computemcp-gateway@electric-sheeple.github.io
   ```

Targets GNOME Shell 46–50. The headless Shell test runs on 50; older
desktops still need hands-on validation.

## What the controls do

- **Gateway** starts, stops or restarts the user unit. Reload tells the
  running gateway to reread its configuration.
- **Targets** shows connections, named environments and session counts.
  Stop runs the configured stop hook, if any. Disable blocks access to
  that target without revoking grants or cancelling jobs. Enable restores
  access without connecting.
- **Multi-job Slurm targets** show route state, not job readiness. Open Route
  logs in without submitting. Start Shared requests a shared allocation.
  Refresh reattaches ready jobs. Detach leaves jobs running. For a second
  factor, use `computeMCP-gatewayctl target-open --2fa TARGET`.
- **Slurm Jobs** fetches a read-only snapshot of active shared and private
  jobs only when opened. Disabled targets can show cached state. Use the
  operator CLI for private submissions and cancellation.
- **Enrollments** shows the source, request ID and requested access before
  approval or denial. Verify these with the requester. Approve grants the
  requested targets, but no Slurm queue or environment. For those, for other
  limits and for a request without named targets (`*`) use
  `computeMCP-gatewayctl approve REQUEST` with the `--access-*` options.
- **Clients** shows grants and a short credential fingerprint. Revoke removes
  a standard non-admin enrollment and closes its sessions, not its jobs.
  Do not reassign the client ID to someone else: job ownership persists.

Disable, enable and revoke require the same gateway admin privileges as
enrollment approval. The extension leaves authentication to `gatewayctl`.
No clearance daemon is required.

The menu opens from cached state and refreshes asynchronously. A timeout is
not proof that an action failed: check the resulting state before trying
again. No action is automatically retried.

## Development

```sh
make test    # GJS tests with fake commands (Python 3)
make pack    # installable ZIP under dist/
make smoke   # GNOME Shell 50 test tool, private D-Bus session, fake commands
```

GPL-3.0-or-later.
