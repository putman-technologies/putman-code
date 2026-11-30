#!/usr/bin/env bash
# Install the pinned AO host for the same Linux user who runs the PutmanCode server.
set -euo pipefail
umask 077
version=v0.15.8
mode=${1:-start}
case "$mode" in start|--install-only) ;; *) echo 'Usage: setup-agent-orchestrator.sh [--install-only]' >&2; exit 2 ;; esac
[[ $# -le 1 && "$(uname -s)" = Linux && "$(id -u)" != 0 ]] || { echo 'Run this on the Linux host as the PutmanCode service user.' >&2; exit 1; }
root="$HOME/.local/share/putmancode/agent-orchestrator"
bin="$HOME/.local/bin/ao"
mkdir -p "$root" "$HOME/.local/bin"
exec 9>"$root/install.lock"
flock -n 9 || { echo 'Another Agent Orchestrator setup is in progress.' >&2; exit 1; }
stage=$(mktemp -d "$root/setup.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
if [[ ! -x "$bin" ]] && ! command -v ao >/dev/null; then
  case "$(uname -m)" in
    x86_64) asset=agent-orchestrator-linux-x64.AppImage; digest=56cdc29e9c519a931916ac976a0d1805386f508d85a16933581d96c6f32cfc2d ;;
    arm64|aarch64) asset=ao-host-linux-arm64.tar.gz; digest=75aaa4a5594298ae1a40785563375c7b8c77786a3221ec235f0ea8596c753f0d ;;
    *) echo 'AO provides Linux host builds for x64 and arm64.' >&2; exit 1 ;;
  esac
  if [[ ! -e "$root/$version" ]]; then
    curl --fail --location --retry 3 "https://github.com/OrchestratorInc/agent-orchestrator/releases/download/$version/$asset" -o "$stage/$asset"
    (cd "$stage" && printf '%s  %s\n' "$digest" "$asset" | sha256sum --check --status)
    if [[ "$asset" == *.AppImage ]]; then
      chmod 700 "$stage/$asset"
      (cd "$stage" && "./$asset" --appimage-extract >/dev/null)
      resources="$stage/squashfs-root/resources"
    else
      tar -xzf "$stage/$asset" -C "$stage"
      resources="$stage/resources"
    fi
    "$resources/daemon/ao" version
    mkdir "$stage/release"
    mv -- "$resources" "$stage/release/resources"
    mv -- "$stage/release" "$root/$version"
  fi
  ln -s "$root/$version/resources/daemon/ao" "$bin"
elif [[ ! -x "$bin" ]]; then
  # Keep an existing installation and make it discoverable by the PutmanCode service.
  ln -s "$(command -v ao)" "$bin"
fi
"$bin" version
[[ "$mode" == --install-only ]] && exit 0
if "$bin" project ls --json >/dev/null 2>&1; then
  echo 'Agent Orchestrator is already running for this account.'
  exit 0
fi
unit_dir="$HOME/.config/systemd/user"
unit=putmancode-agent-orchestrator.service
systemctl --user show-environment >/dev/null
if systemctl --user cat ao-self-hosted.service >/dev/null 2>&1; then
  unit=ao-self-hosted.service
else
  mkdir -p "$unit_dir"
  if [[ ! -e "$unit_dir/$unit" ]]; then
    cat > "$stage/service" <<'UNIT'
[Unit]
Description=Agent Orchestrator for PutmanCode
After=network-online.target

[Service]
Type=simple
ExecStart=/bin/bash -lc 'exec "%h/.local/bin/ao" daemon'
KillMode=process
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNIT
    mv "$stage/service" "$unit_dir/$unit"
  fi
fi
systemctl --user daemon-reload
systemctl --user enable --now "$unit"
for attempt in {1..30}; do
  if "$bin" project ls --json >/dev/null 2>&1; then
    echo 'Agent Orchestrator is ready. Open Orchestrator in PutmanCode and choose your project.'
    exit 0
  fi
  sleep 1
done
echo "The AO daemon did not become ready. Check systemctl --user status $unit." >&2
exit 1
