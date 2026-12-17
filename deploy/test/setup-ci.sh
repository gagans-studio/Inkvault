#!/bin/bash
# まっさらなマシン（GitHub Actions）で setup.sh を流して確かめる。Tailscale と Hermes は偽物に置き換える。
# 本物の Tailscale・Hermes とのつながりは、ここでは確かめられない
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

ok() { echo "OK: $*"; }
ng() { echo "NG: $*" >&2; journalctl -u inkvault -n 40 --no-pager >&2 || true; exit 1; }

install -m 755 deploy/test/fake-tailscale /usr/local/bin/tailscale
id hermes >/dev/null 2>&1 || useradd --create-home hermes
sudo -u hermes mkdir -p /home/hermes/.hermes

./setup.sh --check || ng "前提の確認"
./setup.sh </dev/null || ng "1回目の setup.sh"
ok "1回目"

code() { curl -s -o /dev/null -m 5 -w '%{http_code}' "$@"; }
check() {
  [ "$(code http://127.0.0.1:8790/api/health)" = 200 ] || ng "health が 200 でない"
  # 本人のヘッダーが無ければ入れない
  [ "$(code http://127.0.0.1:8790/api/snapshot)" = 403 ] || ng "TCP から snapshot が開けてしまう"
  [ "$(code --unix-socket /run/inkvault/ts.sock http://x/api/snapshot)" = 403 ] || ng "ソケットからヘッダーなしで開けてしまう"
  systemctl is-active --quiet inkvault || ng "inkvault が動いていない"
  systemctl is-active --quiet inkvault-rootd || ng "inkvault-rootd が動いていない"
  [ "$(stat -c '%U:%G %a' /etc/inkvault/env)" = "root:inkvault 640" ] || ng "env の権限: $(stat -c '%U:%G %a' /etc/inkvault/env)"
  [ "$(stat -c '%a' /etc/inkvault-rootd)" = 700 ] || ng "rootd の設定の権限"
  sudo -u nobody test ! -r /etc/inkvault/env || ng "ほかのユーザーが env を読める"
  grep -q '^INKVAULT_ALLOWED_LOGINS=ci@example.com$' /etc/inkvault/env || ng "ログインの設定: $(grep ALLOWED /etc/inkvault/env)"
}
check
ok "入った状態"

before=$(sha256sum /etc/inkvault/env)
./setup.sh </dev/null || ng "2回目の setup.sh"
[ "$before" = "$(sha256sum /etc/inkvault/env)" ] || ng "2回目で env が変わった"
check
ok "2回目（何度流しても大丈夫）"

# 並べて動かす用: --no-serve なら入口（tailscale serve）に触らず、env の別ポートで起動を待つ
sed -i 's/^INKVAULT_PORT=.*/INKVAULT_PORT=8791/; s#^INKVAULT_NOTIFY_URL=.*#INKVAULT_NOTIFY_URL=http://127.0.0.1:8791/notify-relay#' /etc/inkvault/env
: >/tmp/fake-tailscale-serve.log
./setup.sh --no-serve </dev/null || ng "--no-serve の setup.sh"
[ "$(code http://127.0.0.1:8791/api/health)" = 200 ] || ng "8791 で動いていない"
grep -q -- '--https' /tmp/fake-tailscale-serve.log && ng "--no-serve なのに入口を切り替えた: $(cat /tmp/fake-tailscale-serve.log)"
ok "--no-serve（別ポート・入口は切り替えない）"
