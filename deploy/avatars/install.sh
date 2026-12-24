#!/bin/bash
# エージェントの顔の同期を入れる（任意）。root で、自動デプロイが確かめて入れた /opt/inkvault から写す。
# 入れたあと、/etc/inkvault/env に次の1行を足して、inkvault を再起動する（値は秘密ではない）:
#   INKVAULT_HERMES_HOME=/var/lib/inkvault-avatars
set -euo pipefail
REPO=${REPO:-/opt/inkvault}
install -o root -g root -m 755 "$REPO/deploy/avatars/inkvault-avatar-sync" /usr/local/sbin/inkvault-avatar-sync
install -o root -g root -m 644 "$REPO/deploy/avatars/inkvault-avatar-sync.service" /etc/systemd/system/inkvault-avatar-sync.service
install -o root -g root -m 644 "$REPO/deploy/avatars/inkvault-avatar-sync.timer" /etc/systemd/system/inkvault-avatar-sync.timer
install -d -o root -g root -m 755 /var/lib/inkvault-avatars
systemctl daemon-reload
systemctl enable --now inkvault-avatar-sync.timer
systemctl start inkvault-avatar-sync.service
find /var/lib/inkvault-avatars -type f | sort
grep -q '^INKVAULT_HERMES_HOME=' /etc/inkvault/env 2>/dev/null || echo "次: /etc/inkvault/env に INKVAULT_HERMES_HOME=/var/lib/inkvault-avatars を足して、systemctl restart inkvault"
