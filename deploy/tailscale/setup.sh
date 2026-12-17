#!/bin/bash
# Tailscale の入口を設置する（TASK-247 段1）。root で 1 回だけ（rootreq で依頼する。INSTALL.md 34）。
# tailscale serve --https=8443 → unix ソケット /run/inkvault/ts.sock → アプリ。
# ソケットは tailscaled（root）とアプリ（inkvault）しか開けないので、VPS の中の他のユーザーは本人を名乗れない。
set -euo pipefail
exec 2>&1
trap 'echo "失敗: $BASH_COMMAND（$LINENO 行目）"' ERR

ENVF=/etc/inkvault/env
SOCK=/run/inkvault/ts.sock
LOGIN=${INKVAULT_TS_LOGIN:?INKVAULT_TS_LOGIN に Tailscale のログイン名を入れる}
PORT=8443
# 0 にすると、入口（tailscale serve）は切り替えない（Plasmod と並べて動かすとき。切り替えは docs/MIGRATE-FROM-PLASMOD.md）
SERVE=${INKVAULT_TS_SERVE:-1}

# 1. アプリにソケットを開かせる（/run/inkvault はアプリの持ち物・0750）
install -d -m 0755 /etc/systemd/system/inkvault.service.d
cat >/etc/systemd/system/inkvault.service.d/tailscale.conf <<CONF
[Service]
RuntimeDirectory=inkvault
RuntimeDirectoryMode=0750
Environment=INKVAULT_TAILSCALE_SOCK=$SOCK
CONF

# 2. 許可リストに Tailscale のログイン名を足す（無ければ）。控えを残す
if ! grep -qE "^INKVAULT_ALLOWED_LOGINS=(.*,)?${LOGIN//./\\.}(,|$)" "$ENVF"; then
  cp -p "$ENVF" "$ENVF.bak-$(date +%Y%m%d%H%M%S)"
  if grep -q '^INKVAULT_ALLOWED_LOGINS=' "$ENVF"; then
    sed -i -E "s|^INKVAULT_ALLOWED_LOGINS=(.+)$|INKVAULT_ALLOWED_LOGINS=\\1,$LOGIN|; s|^INKVAULT_ALLOWED_LOGINS=$|INKVAULT_ALLOWED_LOGINS=$LOGIN|" "$ENVF"
  else
    echo "INKVAULT_ALLOWED_LOGINS=$LOGIN" >>"$ENVF"
  fi
fi
grep '^INKVAULT_ALLOWED_LOGINS=' "$ENVF"

# 3. 再起動してソケットができたか
systemctl daemon-reload
systemctl restart inkvault
for _ in $(seq 1 20); do [ -S "$SOCK" ] && break; sleep 0.5; done
ls -ld /run/inkvault "$SOCK"
systemctl is-active inkvault

# 4. tailscale serve（443 の dashboard はそのまま）
if [ "$SERVE" = 1 ]; then
  tailscale serve --bg --https=$PORT "unix:$SOCK"
else
  echo "入口の切り替えは飛ばしました（INKVAULT_TS_SERVE=0）"
fi
tailscale serve status

# 5. 中から確かめる（本人のヘッダーが無いので 403 になるのが正しい。200 なら設定がおかしい）
code=$(curl -s -o /dev/null -w '%{http_code}' --unix-socket "$SOCK" http://x/api/snapshot)
echo "ヘッダーなしの /api/snapshot: $code（403 が正しい）"
[ "$code" = 403 ]
[ "$SERVE" = 1 ] || { echo "完了（入口は未切り替え）。ソケット $SOCK でアプリが動いている"; exit 0; }
echo "完了: tailnet から https://$(tailscale status --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))'):$PORT で開ける"
