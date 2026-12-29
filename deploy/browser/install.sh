#!/bin/bash
# ブラウザカードを本番に入れる。root で: sudo bash /opt/inkvault/deploy/browser/install.sh
# 何度流しても同じ。やること:
#   1. browserbroker ユーザー（ログインなし）と作業場所 /var/lib/inkvault-browser を用意する
#   2. inkvault-browser を /usr/local/bin に置く（root 所有・0755）
#   3. sudoers（inkvault → browserbroker は start / stop のみ）を、visudo で文法を確かめてから入れる
#   4. /etc/inkvault/env に INKVAULT_BROWSER_CMD を足す（あれば書き換える）
#   5. inkvault を再起動して、is-active を出す
# Chromium（chromium / chromium-browser / google-chrome）は自分で入れておく。無ければ止まる。
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "root で実行してください（sudo bash $0）" >&2; exit 1; }
D=$(cd "$(dirname "$0")" && pwd)
for b in chromium chromium-browser google-chrome google-chrome-stable; do command -v "$b" >/dev/null 2>&1 && FOUND=$b && break; done
[ -n "${FOUND:-}" ] || { echo "Chromium が無い（apt install chromium などで入れてから）" >&2; exit 1; }

id browserbroker >/dev/null 2>&1 || useradd --system --home-dir /var/lib/inkvault-browser --shell /usr/sbin/nologin browserbroker
install -d -o browserbroker -g browserbroker -m 0700 /var/lib/inkvault-browser
install -o root -g root -m 0755 "$D/inkvault-browser" /usr/local/bin/inkvault-browser

TMP=$(mktemp); trap 'rm -f "$TMP"' EXIT
cp "$D/sudoers" "$TMP"
visudo -cf "$TMP" >/dev/null || { echo "sudoers の文法が不正。何も入れていない" >&2; exit 1; }
install -o root -g root -m 0440 "$TMP" /etc/sudoers.d/inkvault-browser

ENV=/etc/inkvault/env
LINE='INKVAULT_BROWSER_CMD=sudo -n -u browserbroker /usr/local/bin/inkvault-browser'
[ -f "$ENV" ] || { echo "$ENV が無い" >&2; exit 1; }
if grep -q '^INKVAULT_BROWSER_CMD=' "$ENV"; then
  python3 - "$ENV" "$LINE" <<'PY'
import sys
p, line = sys.argv[1], sys.argv[2]
rows = open(p).read().split("\n")
rows = [line if r.startswith("INKVAULT_BROWSER_CMD=") else r for r in rows]
open(p, "w").write("\n".join(rows))
PY
else
  [ -z "$(tail -c1 "$ENV")" ] || echo >> "$ENV"
  echo "$LINE" >> "$ENV"
fi

systemctl restart inkvault
sleep 2
echo "inkvault: $(systemctl is-active inkvault)"
echo "INKVAULT_BROWSER_CMD の行数: $(grep -c '^INKVAULT_BROWSER_CMD=' "$ENV")"
