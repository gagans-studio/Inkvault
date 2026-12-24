#!/bin/bash
# 顔の同期スクリプトを、root を使わずに確かめる。使い方: bash deploy/avatars/test_avatar_sync.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export SRC=$T/hermes DEST=$T/out OWNER="$(id -u):$(id -g)"
sync() { bash "$HERE/inkvault-avatar-sync"; }
fail() { echo "NG: $1" >&2; exit 1; }
mkdir -p "$SRC/assets" "$SRC/profiles/reki/assets" "$SRC/profiles/acct/assets" "$SRC/profiles/bad.id/assets" "$SRC/profiles/big/assets" "$SRC/profiles/link/assets"
echo secret > "$SRC/auth.json"; echo secret > "$SRC/profiles/reki/.env"
echo a > "$SRC/assets/avatar.png"
echo r > "$SRC/profiles/reki/assets/avatar.webp"; touch -d '2026-12-01 10:00:00' "$SRC/profiles/reki/assets/avatar.webp"
echo x > "$SRC/profiles/reki/assets/notes.txt"
echo x > "$SRC/profiles/bad.id/assets/avatar.png"
head -c 6000000 /dev/zero > "$SRC/profiles/big/assets/avatar.png"
echo s > "$T/outside.png"; ln -s "$T/outside.png" "$SRC/profiles/link/assets/avatar.png"
sync
[ -f "$DEST/assets/avatar.png" ] || fail "default の顔が写っていない"
[ -f "$DEST/profiles/reki/assets/avatar.webp" ] || fail "reki の顔が写っていない"
[ "$(stat -c %Y "$DEST/profiles/reki/assets/avatar.webp")" = "$(stat -c %Y "$SRC/profiles/reki/assets/avatar.webp")" ] || fail "mtime を保っていない"
extra=$(find "$DEST" -type f | grep -v "avatar\.\(png\|webp\)$" || true); [ -z "$extra" ] || fail "顔以外が写っている: $extra"
[ ! -e "$DEST/profiles/bad.id" ] || fail "変わった id を写した"
[ ! -e "$DEST/profiles/big" ] || fail "大きすぎるものを写した"
[ ! -e "$DEST/profiles/link" ] || fail "リンクを写した"
# 替えたら mtime ごと追いつく
echo r2 > "$SRC/profiles/reki/assets/avatar.webp"; touch -d '2026-12-24 12:00:00' "$SRC/profiles/reki/assets/avatar.webp"
sync
[ "$(cat "$DEST/profiles/reki/assets/avatar.webp")" = r2 ] || fail "替えた顔が写っていない"
[ "$(stat -c %Y "$DEST/profiles/reki/assets/avatar.webp")" = "$(stat -c %Y "$SRC/profiles/reki/assets/avatar.webp")" ] || fail "替えたあとの mtime"
# 形式を替える（webp → png）と、古い形式は消える
rm "$SRC/profiles/reki/assets/avatar.webp"; echo p > "$SRC/profiles/reki/assets/avatar.png"
sync
[ -f "$DEST/profiles/reki/assets/avatar.png" ] && [ ! -e "$DEST/profiles/reki/assets/avatar.webp" ] || fail "形式の入れ替え"
# 元から消すと写しからも消える。プロファイルごと消しても
rm "$SRC/assets/avatar.png"; rm -rf "$SRC/profiles/reki"
sync
[ ! -e "$DEST/assets/avatar.png" ] && [ ! -e "$DEST/profiles/reki" ] || fail "消えたものが残っている"
# 元が無ければ失敗する（何も消さない）
mkdir -p "$DEST/profiles/keep/assets"; echo k > "$DEST/profiles/keep/assets/avatar.png"
SRC=$T/none bash "$HERE/inkvault-avatar-sync" 2>/dev/null && fail "元が無いのに成功した" || true
[ -f "$DEST/profiles/keep/assets/avatar.png" ] || fail "元が無いときに写しを消した"
echo OK
