#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "$EUID" -ne 0 ]]; then
  printf '%s\n' '请使用 sudo bash deploy/start-ubuntu.sh。' >&2
  exit 1
fi
if ! command -v docker >/dev/null; then
  . /etc/os-release
  [[ "${ID:-}" == ubuntu ]] || { printf '%s\n' '此安装入口仅适用于 Ubuntu。' >&2; exit 1; }
  apt-get update
  apt-get install -y ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  printf '%s\n' 'Types: deb' 'URIs: https://download.docker.com/linux/ubuntu' "Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}" 'Components: stable' "Architectures: $(dpkg --print-architecture)" 'Signed-By: /etc/apt/keyrings/docker.asc' > /etc/apt/sources.list.d/docker.sources
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker
exec bash "$(dirname -- "${BASH_SOURCE[0]}")/start.sh" "$@"
