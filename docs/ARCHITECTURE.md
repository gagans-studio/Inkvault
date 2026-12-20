# アーキテクチャ

Inkvault の全体の地図。機能の一覧は [README](../README.md)、設置の手順は [docs/INSTALL.md](../docs/INSTALL.md)。


- [1. 全体図](#1-全体図)
- [2. 入口（どこから入るか）](#2-入口どこから入るか)
- [3. 権限の分け方（誰が何をできるか）](#3-権限の分け方誰が何をできるか)
- [4. タスクとカード](#4-タスクとカード)
- [5. エージェントとの受け渡し](#5-エージェントとの受け渡し)
- [6. root 作業の承認](#6-root-作業の承認)
- [7. 変更が本番に入るまで（デプロイ）](#7-変更が本番に入るまでデプロイ)
- [8. Android アプリ（APK）](#8-android-アプリapk)
- [9. リリース](#9-リリース)
- [10. ファイルの地図](#10-ファイルの地図)

---

## 1. 全体図

```mermaid
flowchart TB
  subgraph Phone["オーナーの端末"]
    APK["Android アプリ（APK）"]
    BR["ブラウザ（PWA）"]
  end

  TS["Tailscale :8443<br/>（tailnet の中だけ）"]

  subgraph VPS["VPS（サーバー）"]
    APP["Inkvault アプリ<br/>Bun + Hono / ユーザー inkvault"]
    ROOTD["inkvault-rootd<br/>（root・パスワード承認）"]
    SPOOL["受け渡しフォルダ<br/>inkvault-task / inkvault-memo"]
    AGENTS["エージェント<br/>（VPS 上の別ユーザー）"]
    DEPLOY["自動デプロイ（root）"]
  end

  GH["GitHub<br/>リポジトリ・Actions・Releases"]

  APK --> TS
  BR --> TS
  TS -- "unix ソケット" --> APP
  APP -. "通知（つなぎっぱなし）" .-> APK

  APP -- "承認の中継" --> ROOTD
  AGENTS --> SPOOL
  SPOOL --> APP
  AGENTS -- "rootreq" --> ROOTD

  AGENTS -- "PR" --> GH
  GH -- "main" --> DEPLOY --> APP
  GH -. ".apk（Releases）" .-> APK
```

ポイント:

- **アプリは台帳であり、自分では何も実行しない**。root の作業は inkvault-rootd（root）に頼む。アプリ自身は最小の権限で動く
- **エージェントからアプリへの書き込み**（タスクの登録・メモ）は、受け渡しフォルダに依頼ファイルを置く形（`inkvault-task` / `inkvault-memo`）。鍵は使わず、ファイルの持ち主（OS のユーザー）で「誰が書いたか」を決める
- 画面はブラウザでも APK でも同じもの（APK は VPS の画面を表示している）

## 2. 入口（どこから入るか）

| 入口 | 使う人・端末 | 本人確認 | 状態 |
|---|---|---|---|
| **Tailscale**（`https://<machine>.<tailnet>.ts.net:8443`） | スマホの APK・ブラウザ、PC のブラウザ | tailnet の本人（`許可リストのログイン名`）。tailscaled が付ける | 唯一の入口 |

Tailscale の入口のしくみ:

```mermaid
flowchart LR
  P["スマホ・PC<br/>（Tailscale オン）"] --> S["tailscale serve :8443"]
  S --> U["unix ソケット<br/>/run/inkvault/ts.sock<br/>（開けるのは tailscaled とアプリだけ）"]
  U --> A["アプリ<br/>本人 = Tailscale-User-Login<br/>を許可リストと照らす"]
  X["VPS の中の他のユーザー<br/>（エージェント など）"] -. "ソケットを開けない" .-x U
  X -. "127.0.0.1 にヘッダーを付けても" .-x A
```

- ソケットから来たリクエストにだけ、アプリの中で「Tailscale から来た」という印を付ける。印はリクエストの中身では作れないので、なりすましできない（`src/server/auth.ts`）
- **VPS 自身から tailnet 越しに来たもの（エージェントなど VPS の中のユーザー）は断る**。VPS の端末の持ち主もオーナーなので、そのままだと tailscaled が「オーナー」の名前を付けてしまうため（`X-Forwarded-For` が VPS 自身の住所なら 403）
- root 作業の承認も、Tailscale の入口から（本人＋パスワード）できる

## 3. 権限の分け方（誰が何をできるか）

いちばん大事な設計は「**エージェントが自分の依頼を自分で承認できない**」こと。そのために、OS のユーザーを分けている。

| 誰（OS のユーザー） | 何をする | できないこと |
|---|---|---|
| **inkvault**（アプリ） | 画面・API、判断の記録、inkvault-rootd への依頼 | コード（/opt）を書き換える、root の作業を直接する |
| **エージェント**（VPS の別ユーザー） | `inkvault-task` / `inkvault-memo` で書く（持ち主の OS ユーザーが書き手になる）、開発・PR | アプリの DB・設定を読む、自分の rootreq を承認する |
| **root**（inkvault-rootd・自動デプロイ） | 承認された root 作業、/opt への反映 | パスワード無しで依頼を実行する |
| **オーナー** | 判断・承認（パスワード）、マージ、外部サービスの設定 | — |

鍵・トークン（GitHub など）は `/etc/inkvault/env`（root とアプリだけが読める）にだけ置く。

## 4. タスクとカード

**カード＝Inbox のタスクの見え方**。カードを別に作る処理は無く、何かが起きたら「Inbox のタスクとして投げる」か「元のタスクを Inbox に移す」だけ。

### 状態

```mermaid
stateDiagram-v2
  [*] --> Inbox: エージェントの提案・メモ・見回り
  [*] --> やる: 画面で足す / inkvault-task --status todo
  Inbox --> やる: やる（選択肢を押す）
  Inbox --> 完了: 完了 / 不要
  Inbox --> Inbox: あとで（3時間・明日の朝・来週に戻る）
  やる --> 完了: チェック
  完了 --> Inbox: 元に新しい動き
```

| 状態（画面の名前） | 意味 |
|---|---|
| Inbox | オーナーが決める。ホームの Inbox に出る |
| Todo（やる） | オーナーがやる。期日が近いと出る |
| Doing | エージェントが付ける「作業中」の目印（既存データのために残している） |
| Done（完了） | 終わった。理由が「不要」のものは小さく「不要」と出る |

**滞留**: 開いているタスクのうち、最後に動いてから（`updated_at`）状態ごとの日数を過ぎたもの（`INKVAULT_STALE_DAYS` で変える）。

### タスクの元

| 元 | どう入るか |
|---|---|
| エージェントの見回り・提案 | `inkvault-task add`（同じ元は1件にまとまる。判断は残る）。**Inbox は問いの形＋3行で書く** |
| 共有メニュー・メモ | Inbox のタスクになる |
| 画面で足す | 「やる」で入る |

カードのボタンは、完了・不要・あとで・コメントが固定で、エージェントが付けた選択肢（最大3つ）を押すと、選んだ内容とコメントを記録して Todo にする。

## 5. エージェントとの受け渡し

エージェントがアプリに書く道は2つ。どちらも `inkvault-task` / `inkvault-memo` が使い、**書き手の名前が記録に残る**。同じ（source, key）は1件にまとまる。

| 道 | 使う場面 | 書き手の決まり方 |
|---|---|---|
| 受け渡しフォルダ | 同じ VPS の別ユーザー | ファイルの持ち主の OS ユーザー（`INKVAULT_MEMO_AGENTS`） |
| HTTP（`POST /api/agent/<op>`） | 別のマシン・別のサービス | `Authorization: Bearer` のトークン（`INKVAULT_AGENT_TOKENS`） |

HTTP・MCP で書く鍵（トークン）は、**設定 → エージェント**で発行・失効する（環境変数の書き換えや再起動は要らない）。

1. 「名前」（書き手として記録される。例: `claude-code`）を入れて「発行する」
2. 出てきたトークンを、**その場で**エージェントの設定にコピーする（本体はこの一度しか見られない。アプリには SHA-256 だけが残る）。Claude Code・MCP の JSON・`inkvault-task` の環境変数・curl の書き方が、トークン入りで並ぶ
3. やめるときは一覧の「失効」。すぐ通らなくなる。一覧には、最後に使った時刻が出る

```bash
# エージェント側（別のマシンの例）
export INKVAULT_URL=https://<machine>.<tailnet>.ts.net:8443 INKVAULT_TOKEN=<発行したトークン>
inkvault-task add --source mail --key k1 --title "返信してよいか？"
# curl でも同じ（op はメモの create・list、task.upsert など。本文は JSON）
curl -sS -X POST "$INKVAULT_URL/api/agent/task.upsert" -H "Authorization: Bearer $INKVAULT_TOKEN" -d '{"source":"mail","key":"k1","title":"返信してよいか？"}'
```

環境変数 `INKVAULT_AGENT_TOKENS=名前=SHA-256,…`（`printf %s "$TOKEN" | sha256sum`）でも、同じ鍵を置ける。画面の発行と併用でき、環境変数の分は画面では失効できない。

- 書き手の名前はトークンで決まり、偽れない。同じトークンの中で名乗りを分けたいときだけ `X-Inkvault-As: acct`（記録は `aki/acct`）
- トークンの設定が空なら窓口は 404。失敗が 1 分に 20 回を超えると、全体を一時的に止める（429。総当たりを遅らせる代わりに、嫌がらせで止められる）
- 窓口が受けるのは `/api/agent/` だけ。ほかの API は Tailscale の本人確認のまま。秘密のメモの本文は読めない
- トークン管理の API（`/api/tokens`）は通常のログイン（Tailscale の本人確認）で守られ、エージェントのトークンでは開けない

### MCP

MCP に対応したエージェント（Claude・Hermes など）には、同じ窓口を **MCP サーバー**（`POST /mcp`、Streamable HTTP の状態を持たない版）として出している。メモ・タスク・習慣・定期報告の読み書きが「ツール」（`task_add`・`task_list`・`memo_create` など 14 個）になる。トークンと書き手の記録は HTTP の窓口と同じ（失敗の数も共有）。

```json
{ "mcpServers": { "inkvault": { "type": "http", "url": "https://<machine>.<tailnet>.ts.net:8443/mcp", "headers": { "Authorization": "Bearer <トークン>", "X-Inkvault-As": "acct" } } } }
```

- `X-Inkvault-As` は省いてよい。設定の書き方は使うエージェントごとに少し違う（Claude Code なら `claude mcp add --transport http inkvault <url> --header "Authorization: Bearer <トークン>"`）
- 道具の失敗（存在しないメモなど）は `isError` で返す。エージェントが読んで直せる
- サーバーからの通知の流れ（GET）と、セッションの状態は持たない

#### URL だけで繋ぐ（OAuth）

トークンを手で貼らなくても、エージェントが MCP の URL（`https://<machine>.<tailnet>.ts.net:8443/mcp`）だけで繋げる（Cloudflare などの MCP と同じ）。

1. `/mcp` はトークン無しだと `401` と `WWW-Authenticate: Bearer resource_metadata=…` を返す。相手は `/.well-known/oauth-protected-resource`・`oauth-authorization-server` を読んで窓口を知る
2. `POST /oauth/register` でクライアントを自動登録（戻り先は https か、手元の `http://127.0.0.1`・`localhost` だけ）
3. `GET /oauth/authorize` の**許可の画面**で、オーナーが「許可する」（この画面だけは通常のログイン＝Tailscale の本人確認の内側。PKCE `S256` 必須）
4. `POST /oauth/token` で、許可コード（5 分・1 回きり・メモリだけ）＋ `code_verifier` をトークンに替える

- 発行されるのは、設定画面で発行するのと同じ**エージェントのトークン**（`ivk_…`）。名前は許可の画面の「書き手の名前」（既定はクライアント名。エージェントごとに変える）。設定 → エージェントの一覧に並び、そこで失効できる。期限は付けず、更新用のトークンも無い
- 同じクライアントがもう一度許可すると、前のトークンは失効して 1 本に置き換わる（トークンが増え続けない）
- `/oauth/authorize` の画面は `Referrer-Policy: same-origin`。アプリ全体の `no-referrer` のままだと、ブラウザがフォームの POST に `Origin: null` を付け、CSRF の守り（`sameOriginWrites`）が断ってしまう
- 住所は `INKVAULT_PUBLIC_URL`（無ければ入口が付けた元のホスト名）。Hermes など VPS の中で動くエージェントが許可の画面を開くときは、手元のブラウザの戻り先（`http://127.0.0.1:<port>/callback`）に繋がらないので、移動先の URL をエージェントに貼る

## 6. root 作業の承認

エージェント（cc）が VPS の root 作業をしたいときは、必ずオーナーのパスワード承認を通る。

```mermaid
sequenceDiagram
  participant C as エージェント（cc）
  participant R as inkvault-rootd（root）
  participant A as アプリ
  actor T as オーナー

  C->>R: rootreq submit（スクリプト・理由）
  R-->>A: 承認待ちが1件
  A-->>T: 承認の画面（中身・差分）
  T->>A: 内容を見てパスワード
  A->>R: 承認（パスワード。本人の証明は Tailscale の入口でアプリが確かめる）
  R->>R: 実行・記録
  R-->>C: 結果（rootreq wait）
```

- パスワードは保存もログもしない。5回間違えると15分ロック。1つの依頼は1回だけ実行
- 読むだけの調べ（`rootreq inspect`）と、決まった部品（`rootreq action`。差分・控え・元に戻すつき）もある

## 7. 変更が本番に入るまで（デプロイ）

```mermaid
flowchart LR
  PR["エージェントが PR"] --> M["オーナーがマージ"]
  M --> D{"自動デプロイ<br/>（root の timer）"}
  D -- "ふつうの変更<br/>（src/ など）" --> OPT["/opt に入れて再起動"]
  D -- "root 系の変更<br/>rootd/<br/>deploy/systemd 等" --> HOLD["保留して通知"]
  HOLD --> RR["エージェントが rootreq（apply-held）"] --> T["オーナーが承認"] --> OPT
```

- 自動デプロイは、GitHub の main の commit がオーナーのマージ（署名つき）であることを確かめてから入れる
- 保留中は、それ以降の変更もすべて止まる。マージ後は保留の通知を見て、エージェントが apply-held を出す
- 様子は `/var/lib/inkvault-deploy/`（deployed・build.log）

## 8. Android アプリ（APK）

```mermaid
flowchart TB
  subgraph Build["作る（GitHub Actions: .github/workflows/apk.yml）"]
    PRB["PR（apk/ が変わった）"] --> ART["試しの APK<br/>（Actions の成果物）"]
    TAG["タグ apk-v0.1.0 など"] --> REL["署名した APK<br/>（GitHub Releases）"]
    SEC["署名の鍵<br/>（GitHub Secrets）"] -.-> ART
    SEC -.-> REL
  end
  subgraph Run["動く（スマホ）"]
    L["入口の画面<br/>（APK の中）"] -- "Tailscale の住所に届く？" --> OK{"届く"}
    OK -- "はい" --> W["VPS の Inkvault を表示"]
    OK -- "いいえ" --> E["「Tailscale をオンにしてください」"]
  end
```

- 中身は Capacitor（`apk/`）。**画面は VPS から読む**ので、画面の更新に APK の作り直しは要らない（マージ → 自動デプロイで APK にも出る）
- APK を作り直すのは、ネイティブの部分（ウィジェット・通知・アイコンなど）を変えたときだけ
- 署名の鍵はオーナーが作って GitHub Secrets に入れた（`APK_KEYSTORE_B64` ほか4つ）。**同じ鍵で署名するので上書きで入れ替えられる**。鍵（`hermes.p12`）をなくすと、アンインストールして入れ直しになる
- アプリの中で開くのは `*.ts.net` の住所だけ。それ以外のリンクは Chrome で開く

## 9. リリース

| 版 | 中身 | 状態 |
|---|---|---|
| v1.0 "Hello My WINGMAN" | Android アプリ、通知、ウィジェット、Tailscale への入口の一本化 | リリース済み（`apk-v1.0.0`） |
| v2.0 "さらなる高みへ" | オープンソース化、オフラインのメモ、音声、Discord をやめてアプリで完結 | リリース済み |
| v3.0 "SO ELECTRIC" | チーム、Web Push、配布パッケージと更新コマンド、マージの承認 | リリース済み |
| v4.0 "更なる高みへ" | 秘密のメモ（E2EE）、見た目の Cobalt、指紋・顔の本人確認、統計、チームフラッグ | マージ後にタグ `v4.0.0` |

版の数え方: main にマージするたびに3つ目の数字を1つ上げる（4.0.0 → 4.0.1 …）。名前の付く節目で1つ目か2つ目を上げる。中身は `src/shared/release-notes.ts`（`CHANGELOG.md` はそこから作る）。

**アプリはインターネットに口を出さない**（tailnet の中だけ）。その代わり Tailscale が唯一の入口になる。端末をなくしたら、Tailscale の管理画面でその端末を外す。

## 10. ファイルの地図

| 場所 | 中身 |
|---|---|
| `src/server/` | アプリのサーバー（Bun + Hono）。`app.ts` と `routes/` API、`hub.ts` 状態の持ち主・判断の実行、`model.ts` カードの組み立て、`tasks.ts` タスク、`auth.ts` 本人確認、`index.ts` 起動（TCP と Tailscale のソケット） |
| `src/web/` | 画面（React + Tailwind の PWA） |
| `src/shared/types.ts` | サーバーと画面で共通の型 |
| `rootd/` | inkvault-rootd（root の作業の承認と実行）と `rootreq` |
| `apk/` | Android アプリ（Capacitor）。`www/index.html` が入口の画面 |
| `.github/workflows/apk.yml` | APK のビルドと Release |
| `docs/INSTALL.md` | 入れ方と運用 |
| `deploy/autodeploy/` | 自動デプロイ |
| `deploy/memo-spool/` | `inkvault-task` / `inkvault-memo`（エージェントからアプリへの受け渡し） |
| `deploy/hermes-skills/` | エージェント向けのスキル（`inbox-card` など。名前は Plasmod の名残） |
| `deploy/tailscale/` | Tailscale の入口の設置 |
| `tests/` | テスト（`bun test`） |
