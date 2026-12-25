#!/usr/bin/env bash
# Hermes の各プロファイルの API_SERVER_KEY を、Inkvault の設定（/etc/inkvault/env）に写して再起動する。
#   default の鍵   -> INKVAULT_HERMES_KEY
#   名前つきの鍵   -> INKVAULT_HERMES_KEY_<名前>
# 鍵は画面にも引数にも出さない。Hermes に通る（HTTP 200）鍵だけを書く。表示するのは、場所・返り値・文字数だけ。
# 使い方: sudo bash deploy/set-hermes-keys.sh
set -uo pipefail

HERMES_DIR="${HERMES_DIR:-/home/hermes/.hermes}"
DST="${DST:-/etc/inkvault/env}"
BASE="${BASE:-http://127.0.0.1:8642}"

probe() { # 名前（default は空）と鍵 -> HTTP の返り値
  local path="" cfg
  [ -n "$1" ] && path="/p/$1"
  cfg=$(printf 'header = "Authorization: Bearer %s"\n' "$2")
  curl -s -o /dev/null -w '%{http_code}' -K - "$BASE$path/v1/capabilities" <<<"$cfg"
}
keyof() { grep -m1 '^API_SERVER_KEY=' "$1" 2>/dev/null | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//'; }

declare -A found=()
add() { # 変数名 鍵 場所 名前
  local code; code=$(probe "$4" "$2")
  echo "$3 -> HTTP $code（鍵 ${#2} 文字）→ $1"
  [ "$code" = 200 ] && found[$1]="$2"
}

k=$(keyof "$HERMES_DIR/.env"); [ -n "$k" ] && add INKVAULT_HERMES_KEY "$k" "$HERMES_DIR/.env" ""
for d in "$HERMES_DIR"/profiles/*/; do
  name=$(basename "$d")
  k=$(keyof "$d.env"); [ -n "$k" ] || continue
  var="INKVAULT_HERMES_KEY_$(echo "$name" | tr 'a-z-' 'A-Z_')"
  add "$var" "$k" "${d}.env" "$name"
done

if [ "${#found[@]}" -eq 0 ]; then
  echo "NG: Hermes に通る鍵が見つかりません。何も変更していません"
  exit 1
fi

cp -p "$DST" "$DST.bak-$(date +%Y%m%d-%H%M%S)"
tmp=$(mktemp)
cp "$DST" "$tmp"
for var in "${!found[@]}"; do
  grep -v "^${var}=" "$tmp" > "$tmp.n" || true
  printf '%s=%s\n' "$var" "${found[$var]}" >> "$tmp.n"
  mv "$tmp.n" "$tmp"
done
cat "$tmp" > "$DST"; rm -f "$tmp"

if [ -z "${NO_RESTART:-}" ]; then
  systemctl restart inkvault
  sleep 2
  echo "inkvault: $(systemctl is-active inkvault)"
fi
echo "OK: ${#found[@]} 件の鍵を設定しました（${!found[*]}）"
