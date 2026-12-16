# computeMCP Gateway

A GNOME Shell menu for the local computeMCP user service. The panel icon
shows systemd state. Open the menu to refresh targets, pending enrollments
and clients, or jump to the configuration folder.

## Install

1. Install the gateway and `computeMCP-gatewayctl` on the desktop host.
   Use [the access-controls branch](https://github.com/sliwowitz/computeMCP/tree/feat/gateway-access-controls)
   for target enable/disable and client revocation. Older gateways without
   those capabilities still support the other actions.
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
- **Targets** shows connection state and session counts. Stop releases the
  allocation but a client can reconnect. Disable disconnects everyone but
  retains grants and leaves remote jobs alone. Enable restores
  access without connecting. Use the CLI for interactive second factors.
- **Enrollments** shows the source, request ID and requested access before
  approval or denial. Verify these with the requester. A wildcard grants
  gateway administration, not just access to every target.
- **Clients** shows grants and a short credential fingerprint. Revoke removes
  a standard non-admin enrollment and closes its sessions. That client must
  enroll again.

Disable, enable and revoke require a loopback connection and the gateway's
local `operator.token`. The gateway owns all policy and persistence. No
clearance daemon is required.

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
