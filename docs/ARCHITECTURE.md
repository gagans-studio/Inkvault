# アーキテクチャ

Inkvault の全体の地図。機能の一覧は [README](../README.md)、設置の手順は [docs/INSTALL.md](../docs/INSTALL.md)。


- [1. 全体図](#1-全体図)
- [2. 入口（どこから入るか）](#2-入口どこから入るか)
- [3. 権限の分け方（誰が何をできるか）](#3-権限の分け方誰が何をできるか)
- [4. タスクとカード](#4-タスクとカード)
- [5. エージェントとの受け渡し](#5-エージェントとの受け渡し)
- [6. 変更が本番に入るまで（デプロイ）](#6-変更が本番に入るまでデプロイ)
- [7. Android アプリ（APK）](#7-android-アプリapk)
- [8. リリース](#8-リリース)
- [9. ファイルの地図](#9-ファイルの地図)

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
    AGENTS["エージェント<br/>（VPS 上の別ユーザー）"]
    DEPLOY["自動デプロイ（root）"]
  end

  GH["GitHub<br/>リポジトリ・Actions・Releases"]

  APK --> TS
  BR --> TS
  TS -- "unix ソケット" --> APP
  APP -. "通知（つなぎっぱなし）" .-> APK

  AGENTS --> SPOOL
  SPOOL --> APP

  AGENTS -- "PR" --> GH
  GH -- "main" --> DEPLOY --> APP
  GH -. ".apk（Releases）" .-> APK
```

ポイント:

- **アプリは台帳であり、自分では何も実行しない**。root の作業はしない（管理者が手で行う）。アプリ自身は最小の権限で動く
- **エージェント（AI）からアプリへの読み書き**（タスク・メモ・自分のプロフィール）は、MCP だけ。画面で発行したトークンの名前で「誰が書いたか」を決める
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

## 3. 権限の分け方（誰が何をできるか）

いちばん大事な設計は「**エージェントに root を渡さない**」こと。そのために、OS のユーザーを分けている。

| 誰（OS のユーザー） | 何をする | できないこと |
|---|---|---|
| **inkvault**（アプリ） | 画面・API、判断の記録 | コード（/opt）を書き換える、root の作業をする |
| **エージェント** | MCP で書く（トークンの名前が書き手になる）、開発・PR | アプリの DB・設定を読む、root の作業をする |
| **root**（自動デプロイ） | /opt への反映（署名を確かめたマージだけ） | root 系の変更を自動で入れる（管理者が手で入れる） |
| **オーナー** | 判断、マージ、root の作業、外部サービスの設定 | — |

鍵・トークン（GitHub など）は `/etc/inkvault/env`（root とアプリだけが読める）にだけ置く。

## 4. タスクとカード

**カード＝未読のタスクの見え方**。カードを別に作る処理は無く、何かが起きたら「未読のタスクとして投げる」か「元のタスクを未読の Todo に戻す」だけ。

### 状態

状態は **Todo と Done の2つ**。「未読」は状態ではなく印（`unread`）で、見回り・エージェントが入れたものに付き、オーナーがタスクを開くと消える（Todo のまま残る）。

```mermaid
stateDiagram-v2
  [*] --> Todo: 画面で足す / task_add（status: todo）（既読）
  [*] --> Todo: エージェントの提案・メモ・見回り（未読の印つき）
  Todo --> Todo: 開く（未読が消える）/ あとで（カードを伏せるだけ）
  Todo --> Done: 左の丸を押す / 完了 / 不要
  Done --> Todo: 元に新しい動き（未読で戻る）/ 丸をもう一度
```

| 状態・印 | 意味 |
|---|---|
| Todo | 開いているタスク。期日の近い順に並ぶ |
| 未読（印） | まだ開いていない。カードになる。開くか、判断すると消える |
| Done | 終わった。理由が「不要」のものは小さく「不要」と出る。今日完了したものは一覧の上に畳んで出る（Done today） |

**見直し・寝かせ**: 期日のない Todo には、作った（または期日を外した）7日後の「見直しの日」（`review_at`）が付く。その日が来ると一覧の先頭に「見直し」で出て、期限をつける／寝かせる（1週間・1か月・3か月）を選べる。寝かせている間（`slept`）は、期日なしの列に少し薄く出る。古い状態名（`inbox`・`doing`）を API で受けたときは Todo として扱う。

### タスクの元

| 元 | どう入るか |
|---|---|
| エージェントの見回り・提案 | MCP の `task_add`（同じ元は1件にまとまる。判断は残る）。**未読は問いの形＋3行で書く** |
| 共有メニュー・メモ | 既読の Todo になる |
| 画面で足す | 既読の Todo で入る |

カードのボタンは、完了・不要・あとで・コメントが固定で、エージェントが付けた選択肢（最大3つ）を押すと、選んだ内容とコメントを記録して Todo にする。

## 5. エージェントとの受け渡し

エージェント（AI）がアプリに読み書きする道は **MCP だけ**。**書き手の名前が記録に残る**。同じ（source, key）は1件にまとまる。

MCP で書く鍵（トークン）は、**設定 → エージェント**で発行・失効する（環境変数の書き換えや再起動は要らない）。

1. 「名前」（書き手として記録される。例: `claude-code`）を入れて「発行する」
2. 出てきたトークンを、**その場で**エージェントの設定にコピーする（本体はこの一度しか見られない。アプリには SHA-256 だけが残る）。Claude Code・MCP の JSON・curl の書き方が、トークン入りで並ぶ
3. やめるときは一覧の「失効」。すぐ通らなくなる。一覧には、最後に使った時刻が出る

- 書き手の名前はトークンで決まり、偽れない。同じトークンの中で名乗りを分けたいときだけ `X-Inkvault-As: acct`（記録は `aki/acct`）
- 失敗が 1 分に 20 回を超えると、全体を一時的に止める（429。総当たりを遅らせる代わりに、嫌がらせで止められる）
- 窓口が受けるのは `/mcp` だけ。ほかの API は Tailscale の本人確認のまま。秘密のメモの本文は読めない
- トークン管理の API（`/api/tokens`）は通常のログイン（Tailscale の本人確認）で守られ、エージェントのトークンでは開けない

### タスクごとの会話（話す）

タスクの詳細の「話す」欄から、エージェントと直接会話できる。**MCP は通らない**（MCP は「エージェントが自分から書きに来る」入口のまま）。

```
画面 ──(POST send / GET stream)──> Inkvault サーバー ──(/api/sessions/…/chat/stream)──> Hermes の API サーバー ──> エージェント
```

- 相手は Hermes のプロファイル。**名前つきのプロファイルは、そのプロファイル自身の `API_SERVER_KEY` でないと通らない**（default の鍵は使い回せない）ので、鍵（`INKVAULT_HERMES_KEY_<名前>`）を入れた相手だけ「話す」に出る。名前なしで呼ぶのは `INKVAULT_HERMES_DEFAULT_AGENT`（default プロファイル）、ほかは `/p/<名前>`
- 会話の正本は **Hermes のセッション**（名前は `inkvault-task-<タスク>-<エージェント>`）。1タスク×1エージェントで1本。Inkvault には会話を保存しない。会話の最初の発言にだけ、タスクの内容（番号・題・状態・プロジェクト・期日・本文）と「この画面のタスクの話として答える」「読み書きの道具（task_get など）」を、`<inkvault-task-context>` で囲んで発言の前に付ける（履歴は Hermes が持つので、以降は付けない。画面の履歴では取り除く。前提がまだ入っていない以前の会話は、次の発言に1回だけ付ける）。作成時の `system_prompt` は使わない
- Hermes は、受け取り側が切れると実行を止める。そのため**ストリームはサーバーが持ち**、画面へは別の SSE で中継する（`id` は通し番号。切れても続きから受け直せる）。画面を閉じても返事は最後まで続く
- Agent の画面（`#/agent`、`src/web/Agent.tsx`）は、タスクに結び付けない会話。同じ部品（`TaskChat`）を、タスク番号 0（`FREE_CHAT_ID`）で使う。API・セッション（`inkvault-task-0-<相手>`）・履歴・承認・順番待ちはタスクの会話と同じで、前提は `freePrompt`、未読・通知・working の丸の対象にはならない。会話の番号は並べず、リストのボタンで過去の会話（Inkvault 経由のすべて）を開く。一覧は `GET /api/task-chat/history`: 相手ごとに Hermes の `GET /api/sessions` を引き、id が `inkvault-task-<タスク>-<相手>[-s<n>]` の形で中身のあるものだけを新しい順に返す（`parseChatSessionId`。鍵が合わない相手は `failed` に入れて飛ばす）。タスクの agent 付箋の会話の番号は `#1 #2…` で、横になぞれる（`SessionChips`）
- Chat の画面（`#/chat`、`src/web/Chat.tsx`）は、Beeper とメールの連絡を媒体ごとに一覧して返す。`GET /api/chat-threads?channel=beeper|mail&status=todo|done|all&network=&account=&q=`（`TaskStore.chatThreads`）。媒体は返信先（`chat_ref`）が先、無ければ元（`source`）。Beeper のネットワークは題の終わりの（…）、メールのアカウントは返信先か `source_key` の頭（`src/shared/chat-ref.ts`）。返信は `TaskReply`（タスク画面の chat 付箋）を流用。新しい順に最大 300 件、選び肢と件数は上限と関係なく全件から数える
- ホームの一覧の行の移動（区切りの間・新しく現れる行）は FLIP（`src/web/flip.tsx`）。描き直しのたびに `data-flip` の行の位置を前回と比べ、Web Animations で滑らせる
- 見せるもの: 考え中（thinking）・道具の呼び出し（引数・実行中/完了/失敗・結果）・本文（Markdown、`choices` は押して送れる）・承認（今回だけ／この会話の間／いつも／許可しない）。履歴は Hermes の行（`reasoning`・`tool_calls`・`tool`）から同じ形に組み立てる（`src/shared/task-chat.ts`）
- 守り: 鍵（`INKVAULT_HERMES_KEY`）はサーバーの中だけ。画面からの書き込みは同一オリジンのみ。相手は「呼べる一覧」にあるものだけ。1会話につき同時に1回だけ動かす（409）。同時に動かせる数（429）と1回の上限時間（時間切れで止める）がある
- 承認は、その実行で Hermes が出した依頼の `request_id` と、依頼が示した選択肢にある答えだけ通す

### エージェントの一覧と顔

エージェントの一覧は、実際に書き込んでいる名前（取り消していないトークン・タスクの作成者・メモの書き手）から作る。表示名・役割・色・顔は、エージェント自身が MCP の `profile_set` で付ける（自分の分だけ。顔は PNG・JPEG・WebP を base64 で、2MB まで）。付けなければ、名前の頭文字の丸になる。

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

### 返信（タスクの chat カード）

タスク画面の付箋は **agent**（エージェントとの会話）と、`source: beeper` のタスクだけに付く **chat**（新しい連絡への返信）、meta、log。

- 返信先は、タスクの元の ID（`<チャット ID>:<メッセージ ID>`）のチャットだけ。`multi:` など決められない形は返信欄を出さない（推測で送らない）
- **送る道は、画面用ルート（`POST /api/apptasks/:id/reply`）だけ**。入口の本人確認（§2）の内側なので、VPS の中（エージェントのブラウザなど）からは 403。MCP に送るツールは無い
- 返信先は `tasks.chat_ref`（`beeper:<チャット>[:<発言>]` / `mail:<アカウント>:<番号>`）が先、無ければ元の `source` / `source_key`。元が app のタスクにも、画面の meta か MCP の `chat_attach` で後から付けられる（元は変わらない。形の決まりは `src/shared/chat-ref.ts`）
- エージェントができるのは **`reply_draft`（入力欄に案を入れる）と `chat_attach`（返信先を付ける）まで**。案は `task_reply_drafts` に1タスク1件で残り、画面が開いていれば入力欄に入る。送る文は、押した端末が持っている文（保存済みの案ではない）
- Beeper を動かすのは `deploy/beeper/inkvault-beeper`（`beeperbroker` ユーザー。アプリから `sudo -n -u beeperbroker` で呼ぶ。sudoers で許すのは `inkvault` だけ、`messages`・`unread`（読み取りだけ）・`send`・`media`・`react`・`unreact` のみ）。宛先は数字かチャット ID に限り、実在と一致を確かめ、読み取り専用のチャットには送らない。入れ方は `deploy/beeper/install.sh`
- 取り込み（`INKVAULT_BEEPER_INTAKE=1` のときだけ）: `src/server/beeper-intake.ts` が数分おきに `inkvault-beeper unread`（読み取りだけ）を呼び、相手が最後に話した未読のチャットを `source: beeper`・`kind: reply`・キー `<チャット>:<発言>` のタスクにする（`TaskStore.upsert`）。選別も AI も使わない。同じチャットに開いたタスクがあれば作らず、自分が最後に話したチャット・ミュート中のチャット・人の発言でない通知（`type: NOTICE`。ブリッジのボット、公式アカウントの案内）は作らない。前回の時刻を `app_settings`（`beeper_intake_since`）に持ち、初回は「いま」から、読めなかった回・上限（1回20件）で溢れた回は時刻を進めない。通知は既存の「メール・SNS の新着」がそのまま出る
- メールの取り込み（`INKVAULT_MAIL_INTAKE_ACCOUNTS` があるときだけ）: `src/server/mail-intake.ts` が数分おきに `inkvault-mail unread`（読み取りだけ）を呼び、受信箱の未読を `source: mail`・キー `<アカウント>:<番号>`・`kind: reply` のタスクにする。返信欄（`mail.ts`）はこのキーで使える。選別なし・AI なし
- 表示: 本文は HTML 混じりで届くので、アプリ側（`src/shared/beeper-chat.ts`）で平文にする（`<br>`→改行、`<img alt>`→alt、`<a>`、`&amp;` など）。リアクションは付いた先の発言に絵文字で出し（画像のスタンプは「スタンプ」）、返信先は引用で出す。日付の区切り・同じ人の連投のまとめ・リンク・送ったばかりの発言の仮表示がある
- 添付: 画像・動画・音声・ファイルは `GET /api/apptasks/:id/media/:msgId/:idx` で出す。コマンド `inkvault-beeper media` が、そのチャットの発言から添付の場所（mxc）を引いて取り出す（クライアントから場所は受け取らない・25MB まで）。種類は Beeper の申告でなく中身で決め、画像・動画・音声以外（SVG・HTML・PDF など）は attachment で返す（nosniff・CSP sandbox）。Range 対応、同じ添付はメモリにキャッシュ
- 守り: 1分に10通まで。送った文はタスクの記録に残る（消せない）。メールの返信は別の回

## 6. 変更が本番に入るまで（デプロイ）

```mermaid
flowchart LR
  PR["エージェントが PR"] --> M["オーナーがマージ"]
  M --> D{"自動デプロイ<br/>（root の timer）"}
  D -- "ふつうの変更<br/>（src/ など）" --> OPT["/opt に入れて再起動"]
  D -- "root 系の変更<br/>deploy/systemd 等" --> HOLD["保留して通知"]
  HOLD --> T["管理者が中身を確かめて手で入れる"] --> OPT
```

- 自動デプロイは、GitHub の main の commit がオーナーのマージ（署名つき）であることを確かめてから入れる
- 保留中は、それ以降の変更もすべて止まる。マージ後は保留の通知を見て、管理者が手で入れる
- 様子は `/var/lib/inkvault-deploy/`（deployed・build.log）

## 7. Android アプリ（APK）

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

## 8. リリース

| 版 | 中身 | 状態 |
|---|---|---|
| v1.0 "Hello My WINGMAN" | Android アプリ、通知、ウィジェット、Tailscale への入口の一本化 | リリース済み（`apk-v1.0.0`） |
| v2.0 "さらなる高みへ" | オープンソース化、オフラインのメモ、音声、Discord をやめてアプリで完結 | リリース済み |
| v3.0 "SO ELECTRIC" | チーム、Web Push、配布パッケージと更新コマンド、マージの承認 | リリース済み |
| v4.0 "更なる高みへ" | 秘密のメモ（E2EE）、見た目の Cobalt、指紋・顔の本人確認、統計、チームフラッグ | マージ後にタグ `v4.0.0` |

版の数え方: main にマージするたびに3つ目の数字を1つ上げる（4.0.0 → 4.0.1 …）。名前の付く節目で1つ目か2つ目を上げる。中身は `src/shared/release-notes.ts`（`CHANGELOG.md` はそこから作る）。

**アプリはインターネットに口を出さない**（tailnet の中だけ）。その代わり Tailscale が唯一の入口になる。端末をなくしたら、Tailscale の管理画面でその端末を外す。

## 9. ファイルの地図

| 場所 | 中身 |
|---|---|
| `src/server/` | アプリのサーバー（Bun + Hono）。`app.ts` と `routes/` API、`hub.ts` 状態の持ち主・判断の実行、`model.ts` カードの組み立て、`tasks.ts` タスク、`auth.ts` 本人確認、`index.ts` 起動（TCP と Tailscale のソケット） |
| `src/web/` | 画面（React + Tailwind の PWA） |
| `src/shared/types.ts` | サーバーと画面で共通の型 |
| `apk/` | Android アプリ（Capacitor）。`www/index.html` が入口の画面 |
| `.github/workflows/apk.yml` | APK のビルドと Release |
| `docs/INSTALL.md` | 入れ方と運用 |
| `deploy/autodeploy/` | 自動デプロイ |
| `deploy/hermes-skills/` | エージェント向けのスキル（`inbox-card` など。名前は Plasmod の名残） |
| `deploy/tailscale/` | Tailscale の入口の設置 |
| `tests/` | テスト（`bun test`） |
