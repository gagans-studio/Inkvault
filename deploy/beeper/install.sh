#!/bin/bash
# Beeper の返信（タスクの chat カード）を本番に入れる。root で: sudo bash /opt/inkvault/deploy/beeper/install.sh
# 何度流しても同じ。やること:
#   1. inkvault-beeper を /usr/local/bin に置く（root 所有・0755）
#   2. sudoers（inkvault → beeperbroker は messages / send のみ）を、visudo で文法を確かめてから入れる
#   3. /etc/inkvault/env に INKVAULT_BEEPER_CMD を足す（あれば書き換える。末尾の改行が無くても壊さない）
#   4. inkvault を再起動して、is-active を出す
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "root で実行してください（sudo bash $0）" >&2; exit 1; }
D=$(cd "$(dirname "$0")" && pwd)
id beeperbroker >/dev/null 2>&1 || { echo "beeperbroker ユーザーが無い（Beeper の仲介が未導入）" >&2; exit 1; }

install -o root -g root -m 0755 "$D/inkvault-beeper" /usr/local/bin/inkvault-beeper

TMP=$(mktemp); trap 'rm -f "$TMP"' EXIT
cp "$D/sudoers" "$TMP"
visudo -cf "$TMP" >/dev/null || { echo "sudoers の文法が不正。何も入れていない" >&2; exit 1; }
install -o root -g root -m 0440 "$TMP" /etc/sudoers.d/inkvault-beeper

ENV=/etc/inkvault/env
LINE='INKVAULT_BEEPER_CMD=sudo -n -u beeperbroker /usr/local/bin/inkvault-beeper'
[ -f "$ENV" ] || { echo "$ENV が無い" >&2; exit 1; }
if grep -q '^INKVAULT_BEEPER_CMD=' "$ENV"; then
  python3 - "$ENV" "$LINE" <<'PY'
import sys
p, line = sys.argv[1], sys.argv[2]
rows = open(p).read().split("\n")
rows = [line if r.startswith("INKVAULT_BEEPER_CMD=") else r for r in rows]
open(p, "w").write("\n".join(rows))
PY
else
  [ -z "$(tail -c1 "$ENV")" ] || echo >> "$ENV"
  echo "$LINE" >> "$ENV"
fi

systemctl restart inkvault
sleep 2
echo "inkvault: $(systemctl is-active inkvault)"
echo "INKVAULT_BEEPER_CMD の行数: $(grep -c '^INKVAULT_BEEPER_CMD=' "$ENV")"
