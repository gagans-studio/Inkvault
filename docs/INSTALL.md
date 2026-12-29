# 入れ方と運用

Inkvault は VPS の上で動きます。使うのは **VPS・Hermes・Tailscale・この GitHub リポジトリ** だけです。

## 前提

- Ubuntu 22.04 以降の VPS（root で操作できること）
- [Tailscale](https://tailscale.com/): VPS でログイン済み（`tailscale up`）。スマホや PC も同じ tailnet に入れる
- [Hermes Agent](https://github.com/NousResearch/hermes-agent): 既定は `hermes` ユーザーの `~/.hermes`。違う場所なら `--hermes-user`・`--hermes-home` で指定する

外のインターネットにポートは開けません。入口は Tailscale だけです。

## 入れる

```sh
git clone <このリポジトリ> inkvault && cd inkvault
sudo ./setup.sh --check   # 前提を調べるだけ。何も変えない
sudo ./setup.sh
```

`setup.sh` がやること（何度流しても大丈夫です）:

1. Bun とビルドに要るものを入れる
2. 専用のユーザーを作り、権限の無いユーザーでビルドして `/opt` に置く
3. 設定ファイルを作る。開けるのはこの VPS の Tailscale のログインだけ（`--login` で変更）
4. root 作業の承認（inkvault-rootd）を入れ、承認用のパスワードを決める
5. アプリを起動して、Tailscale の入口を開く

終わると住所（`https://<machine>.<tailnet>.ts.net:8443`）が出ます。

## 最初にすること

アプリを開くと、初回の案内が出ます（呼び名、エージェント、チーム、通知とアプリ）。あとからは **設定** で変えられます。エージェントは Hermes のプロファイルから自動で見つかります。

Android アプリは [Releases](../../../releases) から入れて、最初の画面に住所を入れます。

## 個人の設定とデータの置き場所

どれも VPS の中です。GitHub には上がりません。

| 場所 | 中身 |
|---|---|
| `/etc/inkvault/env` | 設定と秘密の値（root とアプリだけが読める） |
| `/var/lib/inkvault/` | タスク・メモ・判断の記録・呼び名・顔の画像 |
| `/etc/inkvault-rootd/` | 承認のパスワード（root だけが読める） |
| `/opt/inkvault/` | アプリ本体。個人の情報は入らない |

**バックアップ**: `/var/lib/inkvault/` を守ってください。VPS のスナップショットか定期バックアップをおすすめします。

## 設定（`/etc/inkvault/env`）

ふつうは変える必要がありません。変えたら `sudo systemctl restart inkvault`。開けるログインは、アプリの **設定 → VPS → 許可リスト** からも変えられます（root のパスワードが要り、アプリは自動で再起動します）。一覧と例は [deploy/env.example](../deploy/env.example)。

| 名前 | 意味 |
|---|---|
| `INKVAULT_ALLOWED_LOGINS` | 開けるログイン（カンマ区切り）。変えるときは VPS の設定を直す |
| `INKVAULT_HERMES_KEY`・`INKVAULT_HERMES_KEY_<名前>` | Hermes の API サーバーの鍵（`API_SERVER_KEY`）。名前なしで呼ぶ相手（default プロファイル）は前者、ほかは**プロファイルごとの鍵**を後者（例 `INKVAULT_HERMES_KEY_REKI`）。入れた相手だけ、タスクの「話す」に出る。`deploy/set-hermes-keys.sh` で写せる |
| `INKVAULT_HERMES_URL`・`INKVAULT_HERMES_DEFAULT_AGENT` | Hermes の API サーバーの住所（既定 `http://127.0.0.1:8642`）と、名前なしで呼ぶ（default プロファイルの）エージェント（既定 `mica`）。ほかは `/p/<名前>` |
| `INKVAULT_BEEPER_CMD` | Beeper に返信するコマンド（例 `sudo -n -u beeperbroker /usr/local/bin/inkvault-beeper`）。空ならタスクの chat カードは使えない。`sudo bash deploy/beeper/install.sh` が、コマンドの設置・sudoers・この行を入れる |
| `INKVAULT_BEEPER_INTAKE`・`INKVAULT_BEEPER_INTAKE_MIN` | `1` で、Beeper の未読を、見回りを待たずにタスクにする（`INKVAULT_BEEPER_CMD` が要る。既定は無効）。間隔（分、1〜60、既定5）。初回は「いま」から始め、積もっている未読は作らない。コマンドの `unread` を使うので、`deploy/beeper/install.sh` の再実行（sudoers の更新）が先に要る |
| `INKVAULT_MAIL_INTAKE_ACCOUNTS`・`INKVAULT_MAIL_INTAKE_MIN` | メールの未読を、見回りを待たずにタスクにする（`INKVAULT_MAIL_CMD` が要る）。取り込むアカウント名をカンマ区切りで（例 `personal`。空なら無効）。間隔（分、1〜60、既定5）。初回は「いま」から（積もっている未読では作らない）。既読にはしない。同じメールのタスクは終わっていても作り直さない。`deploy/mail/install.sh` を流し直して `unread` を許可する |
| `INKVAULT_MAIL_CMD` | メールに返信するコマンド（例 `sudo -n -u mailbroker /usr/local/bin/inkvault-mail`）。空ならメールのタスクの chat は返信できない。`sudo bash deploy/mail/install.sh` が、コマンドの設置・sudoers・この行を入れる。返信できるのは、タスクの元の ID（`--key`）が `<アカウント名>:<メールの番号>`（例 `personal:11045`）のものだけ |
| `INKVAULT_BROWSER_CMD` | ブラウザカードの窓口コマンド（例 `sudo -n -u browserbroker /usr/local/bin/inkvault-browser`）。空ならブラウザカードは使えない。Chromium を入れてから `sudo bash deploy/browser/install.sh`（ユーザー・コマンド・sudoers・この行を入れる） |
| `INKVAULT_CHAT_MAX_MIN`・`INKVAULT_CHAT_MAX_RUNS` | 1回の返事を待つ上限（既定15分）・同時に動かせる数（既定4） |
| `INKVAULT_OWNER_NAME`・`INKVAULT_DEVELOPER`・`INKVAULT_REPO_URL` | 呼び名の既定、設定に出す開発者とリポジトリ |
| `INKVAULT_TASK_PREFIX` | タスク番号の頭（既定 `TASK`） |

## モデルの追加候補（`/etc/inkvault-models.json`）

モデルの正本は各 Hermes プロファイルの設定です。**設定 → エージェント → モデル** には、いまのモデル（`model.default` / `model.provider`）、購読モデル、別名（`model_aliases` / `model.aliases`）、`fallback_providers`、このファイルの追加候補を、由来つき・重複なしで並べます。アプリで選ぶと Hermes の既定モデルも変わり、次のセッション・次のカードから使います。

このファイルは許可リストではなく、Hermes の設定に無いモデルを追加するためのものです。setup.sh が空（`{}`）で作ります。**設定 → エージェント → 各カード → 追加候補を編集** から変更できます。任意の高価なモデルを追加できないよう、変更には引き続き root の本人確認が必要です。既存の行が Hermes の設定と重複していても移行・削除は不要です。手で書くときの形:

```json
{
  "default": [
    { "provider": "nous", "model": "anthropic/claude-sonnet-4.6", "label": "Sonnet" }
  ]
}
```

キーは Hermes のプロファイル名、`provider` と `model` は Hermes の `model.provider`・`model.default` と同じ書き方です。仲介が毎回読むので、再起動は要りません。プロバイダーのログイン（API キーやサブスク）は Hermes 側で済ませておいてください。

安全上、専用の `base_url`・`api_key`・`key_env`・`api_mode` など追加の接続設定を必要とする別名・フォールバックは、この2項目だけでは切り替え先を再現できないため候補から除外します。現在のモデル設定にこれらがある場合も、接続設定を別プロバイダーへ持ち越さないよう現在のモデルだけを表示します。その場合の切り替えは Hermes 側で行ってください。認証値や接続URLは候補の応答に含めません。

## 任意の部品

無くても動きます。使うときだけ入れます。

| 部品 | 入れ方 |
|---|---|
| エージェントのスキル | `deploy/hermes-skills/` を Hermes の skills に置く。更新は `rootreq action skill.sync` |
| 見回りの登録（メールなど） | `inbox-card` スキルが手順。何を見回るかは、自分のエージェントに決めさせる。無くても手でタスクを足せる |
| エージェントからメモ・タスクを使う | 設定 → エージェント でトークンを発行して、MCP でつなぐ（[ARCHITECTURE](ARCHITECTURE.md) の「エージェントとの受け渡し」） |
| 自動デプロイ | 下の「自動デプロイ」 |

### 自動デプロイ

GitHub の画面でマージされた commit だけを、署名を確かめて `/opt` に入れます。

1. `deploy/autodeploy/deploy.conf.example` を `/etc/inkvault-deploy/deploy.conf` に置いて、リポジトリとあなたのアカウントを書く
2. 読み取り専用の deploy key を作って GitHub に登録する。`inkvault-build` ユーザーを作る
3. `deploy/autodeploy/` の本体と timer を入れて有効にする

root に関わる変更（`rootd/`・`deploy/` の一部）は自動では入りません。アプリの root 作業の承認で入れます（`deploy/rootd/request-held.sh`）。

## エージェントの権限を広げる

Inkvault は、エージェントを見て・頼んで・承認するための画面です。エージェントに何をさせるか（メールを送る、PR をマージする、など）は、Inkvault ではなくエージェント側の設定で決めます。人によって広げたい範囲が違うので、コードを変えずに各自の VPS で決められるようにしています。

| やりたいこと | どこで決めるか |
|---|---|
| 道具を足す（メール、カレンダー、外部サービス） | Hermes: そのプロファイルの `config.yaml` に MCP サーバーを足す（`rootreq action` の MCP の有効化でも入れられる）。Claude Code: 開発エージェントのユーザーで `claude mcp add` |
| GitHub で書き込み・マージをさせる | 書き込み（push・PR）はエージェントのユーザーが使う GitHub のトークンの権限で（fine-grained token で、リポジトリと権限を絞る）。マージはアプリでは行わない（GitHub の画面でオーナーが行う） |
| 何をしてよいか・何をしてはいけないかの決まり | Hermes: プロファイルの `SOUL.md` やスキル。Claude Code: 作業場所の `CLAUDE.md` と `~/.claude/settings.json` の `permissions` |
| 定期的に何かをさせる | アプリの **設定 → エージェント → 定期実行**、または Hermes の cron |

広げるときに気をつけること:

- **本当の歯止めは外側に置く**。エージェントへの指示（「マージは頼まれたときだけ」など）は守られないことがあります。GitHub のブランチ保護、トークンの権限、送信先を絞ったメールのアカウントなど、エージェントが自分では外せないところで止めてください
- **秘密はエージェントの会話に入れない**。API キーやパスワードは、エージェントのユーザーの環境変数やサービスの秘密置き場に置き、会話やタスクに貼らないでください
- **root は広げない**。VPS の root で動く作業は、どの設定でも、アプリの承認（パスワード）を通る形のままにしてください。エージェントのユーザーを sudoers に足すと、この承認を飛ばせてしまいます
- **一つずつ広げる**。足したら、アプリのセッションで小さく試し、何が起きたかを確かめてから次に進むのがおすすめです

## VPS を調べる・直す

| コマンド | 内容 | 承認 |
|---|---|---|
| `rootreq inspect 項目` | サービス・ログ・Hermes の設定やコードを読む。秘密らしい値は伏せる。`rootreq -h` に一覧 | 不要 |
| `rootreq action 部品 引数` | 決まった変更（再起動・cron の停止・MCP の有効化・許可した設定・スキルの更新）。下見と控えつき。`undo` で戻せる | パスワード |
| `rootreq submit --script ファイル` | 自由なスクリプト | パスワード |
| アプリの **設定 → root 作業の承認 → コマンドを実行する** | オーナーが自分で打つ | パスワード |

依頼できるのは `hermes` と開発エージェントのユーザーです。承認できるのはアプリを通したオーナーだけで、依頼した本人は承認できません。

パスワードの変更: `sudo /usr/local/sbin/inkvault-rootd set-password`（5回間違えると15分ロック。変えると解除）。

## 困ったとき

```sh
systemctl status inkvault inkvault-rootd
journalctl -u inkvault -n 50
curl -s http://127.0.0.1:8790/api/health         # {"ok":true}
sudo tailscale serve status
```

- **VPS の中から開くと 403**: 正しい動きです。VPS 自身からのアクセスは通しません
- **承認できない**: Tailscale のログインが `INKVAULT_ALLOWED_LOGINS` にあるか

## アンインストール

```sh
sudo tailscale serve --https=8443 off
sudo systemctl disable --now inkvault inkvault-rootd
sudo rm -rf /opt/inkvault /etc/inkvault /etc/inkvault-rootd /var/lib/inkvault /var/lib/inkvault-rootd
sudo rm -f /etc/sudoers.d/inkvault /etc/systemd/system/inkvault.service /etc/systemd/system/inkvault-rootd.service \
  /usr/local/bin/rootreq /usr/local/sbin/inkvault-rootd
sudo userdel inkvault; sudo userdel inkvault-build
```


## 固定の版（安定版）で更新する

main に追いつく自動デプロイの代わりに、タグ `vX.Y.Z` の Release にあるパッケージを、検証してから入れる方式です（実験中。設定画面のボタンはこれから）。自動デプロイとは同時に使えません（`inkvault-deploy.timer` が動いていると止まります）。

```
sudo inkvault-update check                 # 最新の版・いまの版・権限に関わる部品の差を見る（何も変えない）
sudo inkvault-update apply --version 3.1.0
sudo inkvault-update status                # 前回の結果（STATE/update-status.json）
```

- 入れる前に、sha256 と GitHub の出所証明（`gh attestation verify`。`gh` が要ります）、アーカイブの安全（外へ出るパス・リンク・デバイスを拒否）、権限に関わる部品（broker・bridge・rootd・sudoers・systemd・autodeploy・update）に差がないことを確かめます。差があれば止まるので、中身を確かめて root の手順で入れてください（確かめたうえでアプリだけ入れるなら `--accept-privileged`）。
- 別の場所に展開し、サービスを止めて入れ替え、起動後に health・画面・認証なしの拒否を確かめます。だめなら前の版（`/opt/inkvault.prev`）に自動で戻します。設定とデータには触りません。DB は戻しません。
- 本体は `deploy/update/inkvault-update`。`/usr/local/sbin/` に root で置きます（アプリのパッケージには入りません）。

