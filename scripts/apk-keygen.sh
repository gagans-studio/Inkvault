#!/usr/bin/env bash
# APK の署名鍵を作って、GitHub の secrets に登録する（1回だけ実行する）。
#   使い方:  bash scripts/apk-keygen.sh            （gh でログイン済みの PC で、このリポジトリの中から）
#            bash scripts/apk-keygen.sh --dry-run  （鍵を作るだけ。secrets は書かない）
# パスワードは自動で作る（画面には出さない・コマンドにも渡さない）。
# 鍵とパスワードは ~/inkvault-apk-key/ に残す。なくすと APK を上書き更新できなくなるので、必ずバックアップすること。
set -euo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
DIR="${INKVAULT_KEY_DIR:-$HOME/inkvault-apk-key}"
ALIAS="inkvault"
SECRETS="APK_KEYSTORE_B64 APK_KEYSTORE_PASSWORD APK_KEY_ALIAS APK_KEY_PASSWORD"

command -v openssl >/dev/null || { echo "openssl が要ります" >&2; exit 1; }
if [ "$DRY" = 0 ]; then
  command -v gh >/dev/null || { echo "gh（GitHub CLI）が要ります。gh auth login でログインしてください" >&2; exit 1; }
  gh auth status >/dev/null 2>&1 || { echo "gh にログインしてください（gh auth login）" >&2; exit 1; }
  REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
  # 既に鍵があるなら、上書きしない（上書きすると、入れてあるアプリを更新できなくなる）
  EXISTING="$(gh secret list -R "$REPO" | awk '{print $1}' | grep -x -E 'APK_KEYSTORE_B64|APK_KEYSTORE_PASSWORD|APK_KEY_ALIAS|APK_KEY_PASSWORD' || true)"
  if [ -n "$EXISTING" ] && [ "${FORCE:-0}" != 1 ]; then
    echo "$REPO には、もう署名鍵の secrets があります（$(echo $EXISTING | tr '\n' ' ')）。" >&2
    echo "作り直すと、いま入れているアプリを上書き更新できなくなります。本当に作り直すなら FORCE=1 を付けてください。" >&2
    exit 1
  fi
fi
[ -e "$DIR/inkvault-release.p12" ] && { echo "$DIR に鍵が既にあります。移すか消してから、もう一度実行してください" >&2; exit 1; }

mkdir -p "$DIR"; chmod 700 "$DIR"
umask 077
PASS="$(openssl rand -base64 24 | tr -d '/+=\n' | cut -c1-24)"
# PKCS12 は、keystore と鍵のパスワードが同じ（apksigner はそのまま読める）
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$DIR/key.pem" -out "$DIR/cert.pem" -days 10000 -subj "/CN=Inkvault" 2>/dev/null
export PASS
openssl pkcs12 -export -inkey "$DIR/key.pem" -in "$DIR/cert.pem" -name "$ALIAS" -out "$DIR/inkvault-release.p12" -passout env:PASS
rm -f "$DIR/key.pem" "$DIR/cert.pem"
printf '%s\n' "$PASS" > "$DIR/password.txt"
base64 < "$DIR/inkvault-release.p12" | tr -d '\n' > "$DIR/keystore.b64"

if [ "$DRY" = 1 ]; then
  echo "（dry-run）鍵を $DIR に作りました。secrets は書いていません"
  exit 0
fi

# 値は標準入力で渡す（コマンドラインにも画面にも出さない）
gh secret set APK_KEYSTORE_B64 -R "$REPO" < "$DIR/keystore.b64"
printf '%s' "$PASS" | gh secret set APK_KEYSTORE_PASSWORD -R "$REPO"
printf '%s' "$ALIAS" | gh secret set APK_KEY_ALIAS -R "$REPO"
printf '%s' "$PASS" | gh secret set APK_KEY_PASSWORD -R "$REPO"
rm -f "$DIR/keystore.b64"

echo "登録しました（$REPO の secrets 4つ）。"
echo "鍵とパスワードは $DIR にあります。パスワード管理アプリなどに、このフォルダの2つのファイルを必ずバックアップしてください。"
echo "  inkvault-release.p12 / password.txt"
