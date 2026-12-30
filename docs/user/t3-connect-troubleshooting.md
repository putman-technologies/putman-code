# Connection troubleshooting

Stoke connects each device straight to the host: over your local network, over Tailscale, or over SSH from the desktop app. Stoke builds include no hosted relay or tunnel service. If a device can't reach the host on one of these routes, it can't connect. See [Remote access](./remote-access.md) to set up a route.

## Find the failed step

On the device that can't connect, open **Settings → Environments**, find the environment, and choose **Details** under its error. Stoke shows each step of the connection, what to try, and the facts it collected. **Retry now** tries again at once. **Copy diagnostics** copies everything for a bug report.

On the host, run `t3 status` to see whether the background service is installed and whether local network access is on.

## The host is asleep, offline, or not running Stoke

1. Make sure the host is awake and online.
2. Open or restart Stoke on the host. For a background service, run `t3 service restart`.
3. If Stoke stops when your SSH session ends, set up the [background service](./background-service.md).

## The host doesn't accept connections from other devices

By default Stoke listens only on the host itself.

- **Desktop host**: Turn on **Settings → Sharing & access → Network access**. The desktop app restarts.
- **CLI host**: Run `t3 up --lan` for the background service or `t3 serve --lan` in the foreground. `T3CODE_HOST` in `service.env` overrides this setting.
- Check the host's firewall. It must allow incoming connections to Stoke's port from your network.
- A [managed policy](./managed-policy.md#clients-and-remote-access) can turn off connections from other devices.

## The device can't reach the host

The problem is on the network between the two devices.

1. Check that both devices are on the same network or tailnet.
2. Check for captive portals or dead Wi-Fi.
3. Temporarily turn off VPNs, firewalls, ad blockers, or DNS filters on the device (on iPhone, test turning off Wi-Fi **Connectivity Assist**).
4. Try another network, or add a direct route such as a Tailscale address ([Reach one machine several ways](./remote-access.md#reach-one-machine-several-ways)).

## Tailscale HTTPS doesn't work

- Enable [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) for your tailnet.
- On Linux, grant your user [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission).
- If port 443 is taken on the host, pass `--tailscale-serve-port` to `t3 serve` or `t3 pair`.
- Check that both devices are signed in to the same tailnet.

## SSH environments don't start

- Check that you can sign in from a terminal: `ssh user@example.com`.
- Provider CLIs must be on a non-interactive login shell's `PATH`. Check with `ssh user@example.com 'sh -lc "command -v claude codex"'`.
- For 2FA or Duo hosts on macOS and Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- The host needs `tar`, `gzip`, and `curl` or `wget` to download Stoke's server. It also needs to reach GitHub releases.

See [Desktop-managed SSH](./remote-access.md#desktop-managed-ssh) for more.

## Pairing, session, or access problems

- **Session expired**: Sessions unused for 30 days end. Pair the device again with a new pairing link from the host.
- **Access revoked**: Someone removed this device under **Settings → Sharing & access** on the host. Pair it again with a new pairing link.
- **Missing permissions**: The device's pairing link did not grant the access it needs. Pair it again with a link that grants it.
- **Sign-in not received**: A reverse proxy in front of the host may strip the `Authorization` header. Fix the proxy or pair the device again.
- **Waiting for approval**: A phone signed in to [Stoke+](./putmanplus.md) waits until you allow it on the computer. See [Phones signed in to Stoke+](./remote-access.md#phones-signed-in-to-stoke).

## The clock is off

Sign-ins use short-lived proofs. Turn on automatic date and time on both the host and the device, then retry.

## The host runs an older Stoke

Update Stoke on the host ([Updating Stoke](./updating.md)).

## Temporary errors

HTTP 408, 429, and 5xx errors are usually temporary. Wait a few minutes. Stoke retries on its own.

## Report a problem

Open an issue on [GitHub](https://github.com/putman-technologies/putman-code/issues) or email support@putmantech.com. More help is at [putmantech.com/stoke/support](https://putmantech.com/stoke/support). Include:

- **Copy diagnostics** from the environment's **Details**
- Output of `t3 status` on the host
- The trace ID, if shown
- Recent server logs from `~/.putman-code/userdata/logs` on the host (remove pairing links and codes first)
