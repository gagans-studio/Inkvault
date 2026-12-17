#!/bin/bash
# Claude Code の bridge を入れる（任意）。root で:
#   sudo BRIDGE_USER=<Claude Code を動かすユーザー> bash deploy/bridge/install.sh
# そのユーザーで Claude Code にログインしておくこと。アプリのユーザー（inkvault）とは別にする
set -euo pipefail
REPO=${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}
U=${BRIDGE_USER:?BRIDGE_USER に Claude Code を動かすユーザー名を入れる}
[[ $U =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || { echo "ユーザー名の形が違う: $U" >&2; exit 2; }
[ "$U" != inkvault ] || { echo "アプリのユーザーとは別にする" >&2; exit 2; }
HOME_DIR=$(getent passwd "$U" | cut -d: -f6)
[ -n "$HOME_DIR" ] || { echo "ユーザー $U がいない" >&2; exit 2; }
fill() { sed -e "s#@BRIDGE_USER@#$U#g" -e "s#@BRIDGE_HOME@#$HOME_DIR#g" "$1"; }
install -d -m 755 /usr/local/lib/inkvault-bridge
install -m 755 "$REPO/bridge/inkvault_bridge.py" "$REPO/bridge/thread_channel.py" /usr/local/lib/inkvault-bridge/
fill "$REPO/deploy/bridge/inkvault-dev.conf.in" >/etc/tmpfiles.d/inkvault-dev.conf
fill "$REPO/deploy/bridge/inkvault-bridge.service.in" >/etc/systemd/system/inkvault-bridge.service
chmod 644 /etc/tmpfiles.d/inkvault-dev.conf /etc/systemd/system/inkvault-bridge.service
systemd-tmpfiles --create /etc/tmpfiles.d/inkvault-dev.conf
systemctl daemon-reload
systemctl enable --now inkvault-bridge
systemctl restart inkvault
echo "入れました（bridge のユーザー: $U）。アプリの一覧に Claude Code が出ます"
