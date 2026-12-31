// MCP サーバー（Streamable HTTP の、状態を持たない JSON 版）。POST /mcp。
// Claude や Hermes など MCP に対応したエージェントから、メモとタスクを「ツール」として呼べる。
// 本人確認と書き手の記録は、Authorization: Bearer <トークン>（設定の画面で発行）。中身は ctx.agentRun。
import type { Context } from "hono";
import { authorOf } from "./agent";
import { baseUrl } from "../oauth";
import type { RouteContext } from "./context";

const PROTOCOL = "2025-03-26";
const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 7_200_000; // 顔の画像・image_upload の画像（base64。5MB の画像で約 6.7MB）が入るので

type Schema = { type: "object"; properties: Record<string, unknown>; required?: string[] };
const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const obj = (properties: Record<string, unknown>, required?: string[]): Schema => ({ type: "object", properties, ...(required ? { required } : {}) });

interface Tool {
  name: string;
  /** agentRun に渡す op */
  op: string;
  description: string;
  inputSchema: Schema;
}

const taskId = str("タスクの番号（TASK-123）か数字の id");

export const TOOLS: Tool[] = [
  {
    name: "task_add",
    op: "task.upsert",
    description:
      "タスクを登録・更新する。同じ（source, key）は1件にまとまり、オーナーの判断は残る。状態を省くと「未読の Todo」になる（オーナーが開くまで未読）。未読にするのはオーナーに決めてほしい問いだけ。題は問いの形（〜してよいか？）、本文は「何の話か／選択肢／おすすめ」の3行",
    inputSchema: obj(
      {
        source: str("元の種類（mail・beeper・ops など）"),
        key: str("元の中での ID（スレッド ID など）。同じ値なら同じタスク"),
        title: str("題"),
        body: str("本文"),
        status: { type: "string", enum: ["todo"], description: "省くと未読の Todo。todo を付けると既読の Todo（計画の段・子など）" },
        propose: { type: "array", items: { type: "string" }, description: "オーナーに出す選択肢の提案" },
        choices: { type: "array", description: "選択肢（最大3つ）。{label, instruction}", items: { type: "object" } },
        project: str("プロジェクト名"),
        due: str("期日 YYYY-MM-DD"),
        eventAt: str("元の出来事の時刻（ISO 8601）"),
        url: str("元へのリンク"),
        parent: str("親タスクの番号（TASK-123）"),
        kind: { type: "string", enum: ["reply", "confirm", "todo"], description: "reply＝返信、confirm＝確認（ops も同じ）、todo＝対応（既定）" },
      },
      ["source", "key", "title"],
    ),
  },
  { name: "task_status", op: "task.status", description: "タスクの状態を動かす（todo・done）", inputSchema: obj({ id: taskId, status: { type: "string", enum: ["todo", "done"] }, note: str("ひとこと") }, ["id", "status"]) },
  { name: "task_comment", op: "task.comment", description: "タスクにコメントを足す", inputSchema: obj({ id: num("タスクの数字の id"), text: str("コメント") }, ["id", "text"]) },
  {
    name: "browser_open",
    op: "task.browser_open",
    description:
      "タスクの画面に、実際のブラウザ（ブラウザカード）を開いて url を表示する。オーナーが「browser」タブで見て、タップ・入力もできる（ログインや CAPTCHA は任せる）。http / https のみ・内側のアドレスは不可・30分で閉じる・Cookie は閉じると消える。すでに開いていれば、その url へ移る。操作の結果を読み取る道は無い（見るのはオーナー）",
    inputSchema: obj({ id: taskId, url: str("開く URL（http / https）") }, ["id", "url"]),
  },
  { name: "browser_close", op: "task.browser_close", description: "タスクのブラウザカードを閉じる", inputSchema: obj({ id: taskId }, ["id"]) },
  {
    name: "image_upload",
    op: "task.image_upload",
    description:
      "画像を預けて、agent の発言に写真として出す。data に画像の base64 を渡すと、markdown（![名前](/api/attachments/<id>)）が返る。それを agent カードへの返事の本文にそのまま書くと、吹き出しの中に写真が出る（長押しで保存）。JPEG・PNG・WebP・GIF だけ・1枚 5MB まで。base64 は長いので、先に縮めてから渡す（目安 300KB 以下）。id はどのタスクの画面に出すか（置き場所の記録用）",
    inputSchema: obj({ id: taskId, data: str("画像の base64（data:image/png;base64, が付いていてもよい）"), name: str("表示名・ファイル名（省略可）") }, ["id", "data"]),
  },
  {
    name: "chat_attach",
    op: "task.chat_attach",
    description:
      "タスクの chat カード（返信欄）に、返信先のチャットを付ける・付け替える・外す。元（source・key）が app など何のタスクでも付けられ、元は変わらない。Beeper は <チャット ID>（例 120）か <チャット ID>:<メッセージ ID>、メールは <アカウント名>:<メールの番号>（例 personal:11045）。形が合わないものは 400（宛先を推測しない）。付けただけでは送らない（送信はオーナーが画面で押す）。外すなら ref を null に",
    inputSchema: obj({ id: taskId, ref: { type: ["string", "null"], description: "返信先。null で外す" } }, ["id", "ref"]),
  },
  {
    name: "reply_draft",
    op: "task.reply_draft",
    description:
      "返信の案を、タスクの chat カードの入力欄に入れる・書き換える・取り下げる。送らない（送信はオーナーが画面で押す）。対象は返信先（chat カードの宛先）が決まるタスクだけ（source が beeper・mail の元の形か、chat_attach で付けたもの）。いまの案は task_get の replyDraft で読める。mode: set（既定。全文を置き換える。text が空なら取り下げ）／append（いまの案の後ろに text を足す）／replace（案の中の find を text に書き換える）／clear（取り下げる）",
    inputSchema: obj({ id: taskId, text: str("返信の文（4000字まで）。そのまま送れる形で書く。clear では不要"), mode: { type: "string", enum: ["set", "append", "replace", "clear"] }, find: str("replace のとき、書き換える元の文") }, ["id"]),
  },
  {
    name: "task_chat_get",
    op: "task.chat",
    description:
      "タスクの agent カード（タスクごとのエージェントとの会話）の中身を読む。自分以外のエージェントや、別の会話（セッション）で話した内容も読める。読むだけ。agent を省くと全員分、session で会話を絞る、limit は会話ごとの最新の件数（既定 20、100 まで）。本文と返事だけ（考えた内容・道具の呼び出しは含まない）",
    inputSchema: obj({ id: taskId, agent: str("エージェント名（省略で全員）"), session: num("会話の番号（省略で全部）"), limit: num("会話ごとの件数（既定 20）") }, ["id"]),
  },
  { name: "task_get", op: "task.get", description: "タスクを1件読む（記録つき）", inputSchema: obj({ id: taskId }, ["id"]) },
  { name: "task_find", op: "task.find", description: "登録済みか調べる（source と key から）。判断が残っていればそれも分かる", inputSchema: obj({ source: str("元の種類"), key: str("元の ID") }, ["source", "key"]) },
  {
    name: "task_list",
    op: "task.list",
    description: "タスクの一覧",
    inputSchema: obj({ status: { type: "array", items: { type: "string", enum: ["todo", "done", "dismissed"] } }, source: str("元の種類"), q: str("検索語"), limit: num("件数（既定 50）") }),
  },
  { name: "memo_list", op: "list", description: "メモの一覧・検索", inputSchema: obj({ q: str("検索語"), project: str("プロジェクト"), tag: str("タグ"), archived: { type: "boolean" }, limit: num("件数（既定 50）") }) },
  { name: "memo_get", op: "get", description: "メモを1件読む（秘密のメモの本文は読めない）", inputSchema: obj({ id: num("メモの id") }, ["id"]) },
  {
    name: "memo_create",
    op: "create",
    description: "メモを作る",
    inputSchema: obj({ title: str("題"), body: str("本文"), project: str("プロジェクト"), tags: { type: "array", items: { type: "string" } }, parentId: num("親メモの id") }),
  },
  {
    name: "memo_update",
    op: "update",
    description: "メモを書き換える（渡した項目だけ変わる）。baseUpdatedAt を付けると、ほかで更新されていたら断る",
    inputSchema: obj({ id: num("メモの id"), title: str("題"), body: str("本文"), project: str("プロジェクト"), tags: { type: "array", items: { type: "string" } }, baseUpdatedAt: num("読んだときの updatedAt") }, ["id"]),
  },
  { name: "memo_append", op: "append", description: "メモの本文の最後に足す", inputSchema: obj({ id: num("メモの id"), text: str("足す文") }, ["id", "text"]) },
  { name: "profile_get", op: "profile.get", description: "自分のプロフィール（表示名・役割・色・顔）を読む。自分とは、このトークンの名前", inputSchema: obj({}) },
  {
    name: "profile_set",
    op: "profile.set",
    description:
      "自分のプロフィールを付ける・直す（渡した項目だけ変わる。null で外す）。他のエージェントのものは変えられない。顔は画像ファイル（PNG・JPEG・WebP、2MB まで）を base64 にして avatar に渡す",
    inputSchema: obj({ name: str("表示名（40字まで）"), role: str("役割。名前の下に出す短い説明（40字まで）"), color: str("色 #RRGGBB"), avatar: str("顔の画像の base64（data:image/png;base64, が付いていてもよい）") }),
  },
  { name: "habit_list", op: "habit.list", description: "習慣の一覧（読むだけ。チェックはオーナーが画面で付ける）", inputSchema: obj({}) },
  { name: "project_list", op: "project.list", description: "プロジェクトの一覧（読むだけ）。name を task_add / memo_create の project にそのまま渡す（無い名前を渡すと新しいプロジェクトができるので、先にここで既存の名前を確かめる）。q で名前を絞れる", inputSchema: obj({ q: str("名前に含まれる語（省略で全部）") }) },
];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const ok = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const err = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export function mcpRoutes(ctx: RouteContext) {
  const { app, agentGuard: guard } = ctx;
  const run = ctx.agentRun;

  const handle = async (msg: Rpc, author: string): Promise<unknown | null> => {
    const id = msg.id;
    // 通知（id なし）には返事しない
    if (id === undefined) return null;
    switch (msg.method) {
      case "initialize": {
        const asked = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
        return ok(id, {
          protocolVersion: SUPPORTED.includes(asked) ? asked : PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "inkvault", version: "1" },
          instructions: "メモとタスクを読み書きする。記録の書き手は、このトークンの名前になる。profile_set で、自分の表示名・色・顔を付けられる。",
        });
      }
      case "ping":
        return ok(id, {});
      case "tools/list":
        return ok(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === msg.params?.name);
        if (!tool) return err(id, -32602, `知らないツール: ${String(msg.params?.name)}`);
        const args = msg.params?.arguments;
        if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) return err(id, -32602, "arguments はオブジェクト");
        try {
          const result = await run!(tool.op, (args ?? {}) as Record<string, unknown>, author);
          return ok(id, { content: [{ type: "text", text: JSON.stringify(result ?? null) }], isError: false });
        } catch (e) {
          // 道具の失敗は、プロトコルの失敗ではなく isError で返す（エージェントが読んで直せる）
          return ok(id, { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
        }
      }
      default:
        return err(id, -32601, `知らないメソッド: ${msg.method ?? ""}`);
    }
  };

  const post = async (c: Context) => {
    if (!run) return c.json({ error: "MCP の窓口は使えない" }, 404);
    // 鍵がまだ無くても 401 で答える（OAuth で繋ぐ相手が、案内（resource_metadata）をたどれるように）
    const discover = { "WWW-Authenticate": `Bearer resource_metadata="${baseUrl(ctx.cfg.publicUrl, (n) => c.req.header(n), c.req.url)}/.well-known/oauth-protected-resource/mcp"` };
    const header = c.req.header("Authorization");
    if (!header) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "トークンが要る" } }, 401, discover);
    const who = guard.check(header);
    if ("error" in who) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: who.error } }, who.status, who.status === 401 ? discover : {});
    const author = authorOf(who.name, c.req.header("X-Inkvault-As") || undefined);
    if (!author) return c.json(err(null, -32600, "X-Inkvault-As の形が違う"), 400);
    const text = await c.req.text();
    if (text.length > MAX_BODY) return c.json(err(null, -32600, "依頼が大きすぎる"), 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return c.json(err(null, -32700, "JSON として読めない"), 400);
    }
    const batch = Array.isArray(body);
    const msgs = (batch ? body : [body]) as Rpc[];
    if (!msgs.length || msgs.some((m) => !m || typeof m !== "object" || m.jsonrpc !== "2.0")) return c.json(err(null, -32600, "JSON-RPC 2.0 の形ではない"), 400);
    const replies = (await Promise.all(msgs.map((m) => handle(m, author)))).filter((r) => r !== null);
    if (!replies.length) return c.body(null, 202); // 通知だけ
    return c.json(batch ? replies : replies[0]);
  };

  app.post("/mcp", post);
  // 状態を持たない版なので、サーバーからの通知の流れ（GET）とセッションの終了（DELETE）は無い
  app.get("/mcp", (c) => c.body(null, 405, { Allow: "POST" }));
  app.delete("/mcp", (c) => c.body(null, 405, { Allow: "POST" }));
}
