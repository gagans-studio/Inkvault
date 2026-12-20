#!/bin/bash
# メモの受け渡し（AI → メモ）を設置する。root で 1 回だけ（rootreq で依頼する。INSTALL.md 24）。
# 新しい鍵・グループは作らない。誰が書いたかは依頼ファイルの持ち主（uid）でアプリが決める。
set -euo pipefail
SPOOL=/var/lib/inkvault-spool
ENVF=/etc/inkvault/env

install -d -o root -g root -m 0755 "$SPOOL"
install -d -o inkvault -g inkvault -m 0755 "$SPOOL/memo"
# in: 誰でも置ける・一覧は見られない・他人のファイルは消せない（sticky）
install -d -o inkvault -g inkvault -m 1733 "$SPOOL/memo/in"
# out: 一覧は見られない。返事の名前（ランダムな id）を知っている依頼主だけが読める
install -d -o inkvault -g inkvault -m 0711 "$SPOOL/memo/out"

# アプリの unit は ProtectSystem=strict なので、書ける場所に足す
install -d -m 0755 /etc/systemd/system/inkvault.service.d
cat >/etc/systemd/system/inkvault.service.d/memo-spool.conf <<CONF
[Service]
ReadWritePaths=$SPOOL
CONF

# 設定（秘密ではない）。すでにあれば書かない
grep -q '^INKVAULT_MEMO_SPOOL=' "$ENVF" || echo "INKVAULT_MEMO_SPOOL=$SPOOL/memo" >>"$ENVF"
grep -q '^INKVAULT_MEMO_AGENTS=' "$ENVF" || echo "INKVAULT_MEMO_AGENTS=cc=dev,hermes=hermes" >>"$ENVF"

# CLI は自動デプロイが入れる /opt の写しを指す
ln -sfn /opt/inkvault/deploy/memo-spool/inkvault-memo /usr/local/bin/inkvault-memo
ln -sfn /opt/inkvault/deploy/memo-spool/inkvault-task /usr/local/bin/inkvault-task
ln -sfn /opt/inkvault/deploy/memo-spool/inkvault-report /usr/local/bin/inkvault-report

systemctl daemon-reload
systemctl restart inkvault
sleep 3
systemctl is-active inkvault
journalctl -u inkvault --since -1min --no-pager | grep 'メモの受け渡し' || echo "（起動の記録に受け渡しの行が無い）"
ls -ld "$SPOOL/memo" "$SPOOL/memo/in" "$SPOOL/memo/out"
