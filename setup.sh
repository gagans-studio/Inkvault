#!/bin/bash
# Inkvault を VPS に入れる。Ubuntu 22.04 以降、root で実行する。何度流しても大丈夫。
#
#   前提: Tailscale にログイン済み（tailscale up）／Hermes を入れてある
#   使い方: sudo ./setup.sh [--login you@example.com] [--hermes-user hermes] [--hermes-home パス] [--no-serve] [--check]
#     --login          アプリを開けるログイン（Tailscale）。省略するとこの VPS のログイン
#     --hermes-user    Hermes を動かすユーザー（既定 hermes）
#     --hermes-home    Hermes のフォルダ（既定 そのユーザーのホーム/.hermes）
#     --no-serve       Tailscale の入口（8443）を切り替えない。Plasmod と並べて動かして確かめるとき用。
#                      ポートは /etc/inkvault/env の INKVAULT_PORT（既定 8790）。切り替えは docs/MIGRATE-FROM-PLASMOD.md
#     --check          前提を調べるだけ。何も変えない
set -euo pipefail

BUN_VERSION=1.4.2
APP=inkvault
OPT=/opt/$APP
ETC=/etc/$APP
HERMES_USER=hermes
HERMES_HOME=""
SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
LOGIN=""
CHECK=0
SERVE=1
while [ $# -gt 0 ]; do
  case "$1" in
    --login) LOGIN=${2:?--login にログイン名が要る}; shift 2 ;;
    --hermes-user) HERMES_USER=${2:?--hermes-user にユーザー名が要る}; shift 2 ;;
    --hermes-home) HERMES_HOME=${2:?--hermes-home にパスが要る}; shift 2 ;;
    --no-serve) SERVE=0; shift ;;
    --check) CHECK=1; shift ;;
    -h|--help) sed -n '2,10p' "$0" | cut -c3-; exit 0 ;;
    *) echo "知らない指定: $1" >&2; exit 2 ;;
  esac
done

[[ $HERMES_USER =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || { echo "ユーザー名の形が違う: $HERMES_USER" >&2; exit 2; }
USER_HOME=$(getent passwd "$HERMES_USER" | cut -d: -f6 || true)
[ -n "$HERMES_HOME" ] || HERMES_HOME=${USER_HOME:-/home/$HERMES_USER}/.hermes
[[ $HERMES_HOME == /* && $HERMES_HOME != *[[:space:]\'\"]* ]] || { echo "Hermes のフォルダの形が違う: $HERMES_HOME" >&2; exit 2; }

step() { printf '\n== %s\n' "$*"; }
die() { echo "止めます: $*" >&2; exit 1; }

ts_json() { tailscale status --json; }
ts_field() { ts_json | python3 -c "import json,sys;d=json.load(sys.stdin);print($1)"; }

check() {
  local bad=0
  say() { printf '  %-22s %s\n' "$1" "$2"; }
  if command -v tailscale >/dev/null && [ "$(ts_field "d.get('BackendState','')" 2>/dev/null)" = Running ]; then
    say "Tailscale" "OK（$(ts_field "d['Self']['DNSName'].rstrip('.')")）"
  else
    say "Tailscale" "NG: 入れて tailscale up する"; bad=1
  fi
  if id "$HERMES_USER" >/dev/null 2>&1; then say "ユーザー $HERMES_USER" "OK"; else say "ユーザー $HERMES_USER" "NG: Hermes を $HERMES_USER ユーザーに入れる"; bad=1; fi
  if [ "$(id -u)" = 0 ]; then
    if [ -d "$HERMES_HOME" ]; then say "Hermes" "OK（$HERMES_HOME）"; else say "Hermes" "NG: $HERMES_HOME が無い"; bad=1; fi
  else
    say "Hermes" "root でないと確かめられない"
  fi
  for c in python3 curl git rsync sudo unzip openssl; do
    command -v "$c" >/dev/null || say "$c" "無い（入れます）"
  done
  return $bad
}

if [ "$CHECK" = 1 ]; then
  step "前提の確認（何も変えません）"
  check && echo "このまま入れられます" || { echo "NG を直してください"; exit 1; }
  exit 0
fi

[ "$(id -u)" = 0 ] || die "root で実行してください（sudo ./setup.sh）"
step "前提の確認"
check || die "前提が足りません"

step "必要なものを入れる"
need=()
for c in python3 curl git rsync sudo unzip openssl; do command -v "$c" >/dev/null || need+=("$c"); done
# 指紋での本人確認（inkvault-rootd が署名を確かめる）に python3-cryptography を使う
/usr/bin/python3 -c 'import cryptography' 2>/dev/null || need+=(python3-cryptography)
if [ "${#need[@]}" -gt 0 ]; then apt-get update -qq && apt-get install -y -qq "${need[@]}"; fi
if ! command -v bun >/dev/null || [ "$(bun --version 2>/dev/null)" != "$BUN_VERSION" ]; then
  T=$(mktemp -d)
  BUN_ZIP="bun-linux-$(uname -m | sed 's/x86_64/x64/').zip"
  BUN_URL="https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION"
  curl -fsSL -o "$T/$BUN_ZIP" "$BUN_URL/$BUN_ZIP"
  curl -fsSL -o "$T/SHASUMS256.txt" "$BUN_URL/SHASUMS256.txt"
  (cd "$T" && grep " $BUN_ZIP\$" SHASUMS256.txt | sha256sum -c --quiet -) || die "bun のチェックサムが合わない"
  unzip -q "$T/$BUN_ZIP" -d "$T"
  install -m 755 -o root -g root "$T"/bun-linux-*/bun /usr/local/bin/bun
  rm -rf "$T"
fi

step "ユーザーと置き場所"
id "$APP" >/dev/null 2>&1 || useradd --system --create-home --home-dir "/var/lib/$APP" --shell /usr/sbin/nologin "$APP"
id inkvault-build >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin inkvault-build
install -d -m 750 -o root -g "$APP" "$ETC"
install -d -m 755 -o root -g root "$OPT"

step "ビルド（権限の無いユーザーで）"
B=$(mktemp -d)
trap 'rm -rf "$B"' EXIT
rsync -a --exclude .git --exclude node_modules --exclude dist "$SRC/" "$B/src/"
install -d -o inkvault-build "$B/home"
chown -R inkvault-build "$B/src"
chmod 755 "$B"
sudo -u inkvault-build env HOME="$B/home" TMPDIR="$B/home" bash -c "cd '$B/src' && bun install --frozen-lockfile --ignore-scripts && bun node_modules/vite/bin/vite.js build"
rsync -a --delete --chown=root:root --chmod=D755,F644 "$B/src/" "$OPT/"

step "設定"
[ -n "$LOGIN" ] || LOGIN=$(ts_field "d['User'][str(d['Self']['UserID'])]['LoginName']")
HOSTNAME_TS=$(ts_field "d['Self']['DNSName'].rstrip('.')")
if [ ! -e "$ETC/env" ]; then
  umask 027
  cat >"$ETC/env" <<ENV
INKVAULT_PORT=8790
INKVAULT_ALLOWED_LOGINS=$LOGIN
INKVAULT_PUBLIC_URL=https://$HOSTNAME_TS:8443
INKVAULT_NOTIFY_URL=http://127.0.0.1:8790/notify-relay
INKVAULT_NOTIFY_TOKEN=$(openssl rand -hex 32)
ENV
  umask 022
  chown root:"$APP" "$ETC/env"
  echo "  $ETC/env を作りました（ログイン: $LOGIN）"
else
  echo "  $ETC/env はあるので、そのまま使います"
fi

step "root 作業の承認（inkvault-rootd）"
install -m 755 -o root -g root "$OPT/rootd/inkvault-rootd" /usr/local/sbin/inkvault-rootd
install -m 755 -o root -g root "$OPT/rootd/rootreq" /usr/local/bin/rootreq
install -m 644 -o root -g root "$OPT/deploy/rootd/inkvault-rootd.service" /etc/systemd/system/inkvault-rootd.service
install -d -m 700 /etc/inkvault-rootd
if [ ! -e /etc/inkvault-rootd/config ]; then
  req=$HERMES_USER
  id cc >/dev/null 2>&1 && req="cc $req"
  printf 'REQUESTERS=%s\nAPPROVER=%s\nHERMES_USER=%s\nHERMES_HOME=%s\nHERMES_BIN=%s\n' "$req" "$APP" "$HERMES_USER" "$HERMES_HOME" "$USER_HOME/.local/bin/hermes" >/etc/inkvault-rootd/config
  chmod 600 /etc/inkvault-rootd/config
fi
if [ ! -e /etc/inkvault-rootd/passwd ]; then
  if [ -t 0 ]; then
    echo "  root 作業を承認するときのパスワードを決めてください（ほかと使い回さない）"
    /usr/local/sbin/inkvault-rootd set-password
  else
    echo "  あとで設定してください: sudo /usr/local/sbin/inkvault-rootd set-password"
  fi
fi

step "サービス"
install -m 644 -o root -g root "$OPT/deploy/systemd/inkvault.service" /etc/systemd/system/inkvault.service
systemctl daemon-reload
systemctl enable --now inkvault-rootd
systemctl enable inkvault
systemctl restart inkvault
# 待つポートは env の INKVAULT_PORT（無ければ 8790）。並べて動かすときは変えてある
PORT=$(sed -n 's/^INKVAULT_PORT=//p' "$ETC/env" | tail -1)
PORT=${PORT:-8790}
[[ $PORT =~ ^[0-9]+$ ]] || die "INKVAULT_PORT の形が違う: $PORT"
for _ in $(seq 1 30); do
  curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$PORT/api/health" && break
  sleep 1
done
curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$PORT/api/health" || die "アプリが起動しません: journalctl -u inkvault -n 30"

step "Tailscale の入口"
INKVAULT_TS_LOGIN=$LOGIN INKVAULT_TS_SERVE=$SERVE bash "$OPT/deploy/tailscale/setup.sh"

step "できました"
if [ "$SERVE" = 1 ]; then
  echo "  開く: https://$HOSTNAME_TS:8443"
else
  echo "  入口（8443）は切り替えていません。アプリは 127.0.0.1:$PORT と /run/inkvault/ts.sock で動いています"
fi
echo "  （Tailscale につないだ端末で、$LOGIN のログインだけが開けます）"
echo "  Android アプリは GitHub の Releases から。最初の画面に上の住所を入れてください"
