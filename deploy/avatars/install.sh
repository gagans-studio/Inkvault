#!/bin/bash
# エージェントの顔の同期を、これ1本で入れる（任意）。root で:  sudo bash /opt/inkvault/deploy/avatars/install.sh
# 自動デプロイが確かめて入れた /opt/inkvault から写し、タイマーを有効にし、初回の同期をして、
# /etc/inkvault/env に INKVAULT_HERMES_HOME を足し（無ければ。秘密ではない）、inkvault を再起動する。何度流しても同じ。
set -euo pipefail
REPO=${REPO:-/opt/inkvault}
ENVF=${ENVF:-/etc/inkvault/env}
DEST=${DEST:-/var/lib/inkvault-avatars}
install -o root -g root -m 755 "$REPO/deploy/avatars/inkvault-avatar-sync" /usr/local/sbin/inkvault-avatar-sync
install -o root -g root -m 644 "$REPO/deploy/avatars/inkvault-avatar-sync.service" /etc/systemd/system/inkvault-avatar-sync.service
install -o root -g root -m 644 "$REPO/deploy/avatars/inkvault-avatar-sync.timer" /etc/systemd/system/inkvault-avatar-sync.timer
install -d -o root -g root -m 755 "$DEST"
systemctl daemon-reload
systemctl enable --now inkvault-avatar-sync.timer
systemctl start inkvault-avatar-sync.service
echo "== 写った顔 =="
find "$DEST" -type f | sort
if grep -q '^INKVAULT_HERMES_HOME=' "$ENVF" 2>/dev/null; then
  sed -i "s|^INKVAULT_HERMES_HOME=.*|INKVAULT_HERMES_HOME=$DEST|" "$ENVF"
else
  [ -z "$(tail -c1 "$ENVF" 2>/dev/null)" ] || echo >> "$ENVF"
  echo "INKVAULT_HERMES_HOME=$DEST" >> "$ENVF"
fi
echo "== $ENVF =="; grep '^INKVAULT_HERMES_HOME=' "$ENVF"
systemctl restart inkvault
sleep 2
systemctl is-active inkvault
