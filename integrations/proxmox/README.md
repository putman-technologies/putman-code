# Self-hosted desktops for Stoke

Install this optional console adapter on the Linux host that runs Stoke. Use one Stoke server per pair of VMs. Reservations are local to that process. Both desktops persist across chats, including files, browser sessions and sign-ins. Use dedicated guests with US keyboard layouts and standard user accounts. Leave the guests running and signed in.

## Provision

Create a dedicated Proxmox user with only `VM.Console` on the two guest IDs. Obtain the Proxmox node certificate through a trusted administrative connection. The node name must match its certificate. The adapter uses HTTPS and WebSocket connections to port 8006. It needs no incoming ports on the guests.

From the checkout, as the Stoke server user, install with Python 3.12 and uv.

```sh
umask 077
dir="$HOME/.config/stoke/computers"
mkdir -p "$dir"
chmod 700 "$dir"
uv venv --python 3.12 "$dir/.venv"
uv pip install --python "$dir/.venv/bin/python" asyncvnc==1.3.0 'cryptography<48' websockets==17.4 pillow==13.0.0
install -m 600 integrations/proxmox/console.py "$dir/console.py"
```

Save the certificate as `cert.pem` in that directory. Create a mode 0600 `proxmox.json` there with your host address, node name, console credentials and VM IDs. Keep this file outside source control.

```json
{
  "host": "pve.example.org",
  "node": "pve",
  "username": "console@pve",
  "password": "REPLACE_LOCALLY",
  "linux": 101,
  "windows": 102
}
```

For a linked Mac, write its Stoke environment ID alone in the file `mac` in the same directory. Use a full-access link. Without this file, Stoke tries the local Mac. Run the updated Stoke build on both machines for activity detection.

```sh
cat > "$dir/console" <<'SH'
#!/bin/sh
exec "$HOME/.config/stoke/computers/.venv/bin/python" -I "$HOME/.config/stoke/computers/console.py"
SH
chmod 700 "$dir/console"
```

Restart Stoke after installing or removing the executable. Remove it to disable automatic routing. Revoke the console account when retiring the adapter.

## Use

Omit both `environmentId` and `computer` on the first `computer_screenshot`. Automatic selection prefers the Mac, then Linux, then Windows. Use the returned computer on subsequent calls. A new screenshot with `computer: "auto"` retries the Mac. Explicit targets, Mac app or display requests, and zoom stay on their requested machine. The separate `cloud` option uses InstaBox.

An idle guest reservation expires after two minutes. Take another screenshot before acting. Input never fails over. If a connection drops, inspect the desktop before repeating any action. VM input uses pixel coordinates and US keyboard characters. VM consoles do not provide Mac element references or an InstaBox watch link.
