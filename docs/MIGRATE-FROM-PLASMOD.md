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
2. **別のポートで並べて動かす**。コードを `/opt/inkvault` に置き、バックアップの**写し**を `/var/lib/inkvault/inkvault.db` に置く。`INKVAULT_PORT` は Plasmod と違う値にする。パスワードで秘密のメモが開くことを確かめる。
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
