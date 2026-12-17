# Plasmod から Inkvault への切り替え（手順案）

> **状態: 手順案です。まだ実機で通していません。** 切り替えの日に、上から順に確かめながら実行します。
> 先に別のポートで並べて動かし、パスワードと指紋が通ることを確かめてから本番を替えます。

## 何が引き継がれるか

| もの | 引き継ぎ |
| --- | --- |
| メモ・プロジェクト・タスク・習慣のデータ | DB ファイルをコピーすれば、そのまま |
| E2EE の鍵束・パスワード・回復コード | DB の中にあるので、そのまま。**暗号の区切り文字列は改名していない**（`tests/e2ee-compat.test.ts` が守る） |
| ブラウザ版の指紋（パスキー） | 住所（Tailscale のホスト名）が同じなら、そのまま |
| APK の指紋 | **入れ直し**（アプリ ID が `dev.plasmod.app` → `dev.inkvault.app` に変わるため）。パスワードで開いてから登録し直す |
| 端末の写し（IndexedDB・設定） | 名前を変えていないので、そのまま |

## 改名したもの

| 前 | 後 |
| --- | --- |
| 環境変数 `PLASMOD_*` | `INKVAULT_*`（**互換の読み替えなし**。`/etc/plasmod/env` の中身を書き換える） |
| `~/.plasmod`、`/var/lib/plasmod`、`plasmod.db` | `~/.inkvault`、`/var/lib/inkvault`、`inkvault.db` |
| `/opt/plasmod`、`/etc/plasmod/`、ユーザー `plasmod` | `/opt/inkvault`、`/etc/inkvault/`、ユーザー `inkvault` |
| `plasmod.service` ほかの systemd の部品 | `inkvault.service` ほか |
| `plasmod-task`・`plasmod-memo`（エージェントが使う窓口） | `inkvault-task`・`inkvault-memo`（**旧名の別名を残す**: 下の手順 6） |
| アプリ ID `dev.plasmod.app` | `dev.inkvault.app` |

## 手順

1. **バックアップ**（必ず先に）。Plasmod を止めずに、SQLite の機能で一貫した写しを取る。
   ```bash
   sudo -u plasmod python3 - <<'PY'
   import sqlite3
   src = sqlite3.connect("file:/var/lib/plasmod/plasmod.db?mode=ro", uri=True)
   dst = sqlite3.connect("/var/lib/plasmod/plasmod.db.bak-before-inkvault")
   src.backup(dst); dst.close(); src.close()
   PY
   ```
2. **別のポートで並べて動かす**。Plasmod の入口（Tailscale の 8443）には触れない。
   ```bash
   # 2-1. env を読み替えて、ポートを Plasmod（8790）と別にする（元の /etc/plasmod/env は残る）
   sudo install -d -m 750 -o root -g root /etc/inkvault
   sudo sed 's/^PLASMOD_/INKVAULT_/' /etc/plasmod/env | sudo tee /etc/inkvault/env >/dev/null
   sudo sed -i 's/^INKVAULT_PORT=.*/INKVAULT_PORT=8791/' /etc/inkvault/env
   grep -q '^INKVAULT_PORT=' /etc/inkvault/env || echo 'INKVAULT_PORT=8791' | sudo tee -a /etc/inkvault/env >/dev/null
   sudo grep -c PLASMOD /etc/inkvault/env      # 0 なら読み替え漏れなし（値は表示しない）
   # 2-2. 入れる（--no-serve: 入口の 8443 は切り替えない。setup.sh が env の権限と所有者を整える）
   sudo ./setup.sh --no-serve --login <Tailscale のログイン名>
   # 2-3. 止めずに取った DB の写しを置く（本番のデータの写し。Plasmod 側は読むだけ）
   sudo systemctl stop inkvault
   sudo -u plasmod python3 - <<'PY'
   import sqlite3
   src = sqlite3.connect("file:/var/lib/plasmod/plasmod.db?mode=ro", uri=True)
   dst = sqlite3.connect("/tmp/inkvault-copy.db")
   src.backup(dst); dst.close(); src.close()
   PY
   sudo install -m 600 -o inkvault -g inkvault /tmp/inkvault-copy.db /var/lib/inkvault/inkvault.db && rm /tmp/inkvault-copy.db
   sudo rsync -a --chown=inkvault:inkvault /var/lib/plasmod/avatars /var/lib/plasmod/shares /var/lib/inkvault/
   sudo systemctl start inkvault
   curl -s http://127.0.0.1:8791/api/health
   ```
   ブラウザで確かめるには、別の入口（8444）を足す。8443 の Plasmod には触れない。
   ```bash
   sudo sed -i 's#^INKVAULT_PUBLIC_URL=.*#INKVAULT_PUBLIC_URL=https://<machine>.<tailnet>.ts.net:8444#' /etc/inkvault/env   # 無ければ行を足す
   sudo systemctl restart inkvault
   sudo tailscale serve --bg --https=8444 unix:/run/inkvault/ts.sock
   ```
   `https://<machine>.<tailnet>.ts.net:8444` を開き、パスワードと指紋での確認、メモ・タスクが Plasmod と同じ内容で見えることを確かめる（本人確認は本番と同じ）。確認が済んだら `sudo tailscale serve --https=8444 off`。
3. **本番の切り替え**: `plasmod.service` と `plasmod-deploy.timer` を止める → もう一度 DB の写しを取り直して `/var/lib/inkvault/inkvault.db` に置く（手順 1 の `backup` で、止めた状態の最終版を使う）→ `/etc/plasmod/env` の `PLASMOD_` を `INKVAULT_` に書き換えた `/etc/inkvault/env` を置く → `inkvault.service` を起動。
4. 自動デプロイ（`inkvault-deploy`）の向き先を `gagans-studio/Inkvault` にして有効化。
5. 動作を確認してから、旧 Plasmod の systemd の部品を無効化する（**消すのは、数日動かしたあと**）。
6. エージェントのスキルが `plasmod-task`・`plasmod-memo` を呼ぶので、切り替え中は旧名の別名を置く。
   ```bash
   sudo ln -s /usr/local/bin/inkvault-task /usr/local/bin/plasmod-task
   sudo ln -s /usr/local/bin/inkvault-memo /usr/local/bin/plasmod-memo
   ```
   エージェントのスキルを新名に直したら、別名を外す。
7. APK は `dev.inkvault.app` で入れ直す（旧アプリは、パスワードでの確認が済んでから消す）。

## 戻し方

手順 3 の前なら、Plasmod は動いたままなので何もしなくてよい。手順 3 のあとで戻すときは、`inkvault.service` を止め、`plasmod.service` を起動する（`/var/lib/plasmod` は消していない）。切り替えのあとに Inkvault 側で書いたデータは Plasmod に戻らない。
