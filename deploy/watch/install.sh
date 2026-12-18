#!/bin/bash
# 監察チーム（ITS・戦略立案）の週次データの収集ジョブを入れる（任意）。root で、自動デプロイが確かめて入れた /opt/inkvault から写す。
# 出力は /var/lib/inkvault-watch（its.md・strategy.md）。旧名 /var/lib/plasmod-watch は、読む側（its・strategy の cron の前処理）が直るまで、ここへの別名にする。
set -euo pipefail
REPO=${REPO:-/opt/inkvault}
install -o root -g root -m 755 "$REPO/deploy/watch/inkvault-watch-collect" /usr/local/sbin/inkvault-watch-collect
install -o root -g root -m 644 "$REPO/deploy/watch/inkvault-watch-collect.service" /etc/systemd/system/inkvault-watch-collect.service
install -o root -g root -m 644 "$REPO/deploy/watch/inkvault-watch-collect.timer" /etc/systemd/system/inkvault-watch-collect.timer
systemctl daemon-reload
systemctl enable --now inkvault-watch-collect.timer
systemctl start inkvault-watch-collect.service
# 旧名の別名（実体のディレクトリが残っていれば、脇へ寄せてから）
if [ -d /var/lib/plasmod-watch ] && [ ! -L /var/lib/plasmod-watch ]; then mv /var/lib/plasmod-watch /var/lib/plasmod-watch.old; fi
[ -e /var/lib/plasmod-watch ] || ln -s /var/lib/inkvault-watch /var/lib/plasmod-watch
ls -l /var/lib/inkvault-watch/ /var/lib/plasmod-watch
