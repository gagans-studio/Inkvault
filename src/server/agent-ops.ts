// AI（MCP でつながったエージェント）がメモ・タスク・習慣・プロフィールを読み書きする操作。MCP の窓口（routes/mcp.ts）が呼ぶ。
// 「誰が書いたか」は、MCP のトークンの名前（書き手）で決まる。
//
// できるのは 読む・探す・作る・書き換える・追記する まで。アーカイブ（消す）は画面から、オーナーだけ。
import type { AgentProfiles } from "./agent-profiles";
import { AttachmentError, type AttachmentStore } from "./attachments";
import type { HabitStore } from "./habits";
import { MemoError, type MemoStore } from "./memos";
import type { ProjectStore } from "./projects";
import { beeperChatOf } from "./beeper";
import { mailTargetOf } from "./mail";
import { BrowserError, type BrowserSessions } from "./browser";
import type { ReplyDrafts } from "./replies";
import { MAX_SESSIONS, type TaskChat } from "./task-chat";
import { normalizeStatus, TaskError, type TaskStatus, type TaskStore } from "./tasks";

export class AgentOps {
  constructor(
    private memos: MemoStore,
    private tasks: TaskStore | null = null,
    /** タスクが変わったら（カードを出し直す） */
    private onTasks: () => void = () => {},
    private habits: HabitStore | null = null,
    private profiles: AgentProfiles | null = null,
    private projects: ProjectStore | null = null,
    /** 返信の下書き（入力欄に案を入れるだけ。送るのは画面から、オーナーだけ） */
    private replies: ReplyDrafts | null = null,
    /** ブラウザカード（開く・閉じるだけ。操作はオーナーが画面から） */
    private browser: BrowserSessions | null = null,
    /** タスクの agent カードの会話（読むだけ） */
    private chat: TaskChat | null = null,
    /** 添付の写真（agent が画像を出すとき。MCP の image_upload） */
    private attachments: AttachmentStore | null = null,
  ) {}

  run(op: string, a: Record<string, unknown>, author: string): unknown {
    if (op.startsWith("task.")) return this.runTask(op.slice("task.".length), a, author);
    // 自分の表示名・色・顔（MCP の profile_get / profile_set）
    if (op.startsWith("profile.")) {
      if (!this.profiles) throw new MemoError("プロフィールは使えない", 404);
      return this.profiles.run(op.slice("profile.".length), a, author);
    }
    // 習慣は読むだけ（チェックはオーナーが画面で付ける）
    if (op === "habit.list") {
      if (!this.habits) throw new MemoError("習慣は使えない", 404);
      return this.habits.overview();
    }
    // プロジェクトの一覧は読むだけ（画面の設定と同じ: 完了・空のものも全部。name は task_add / memo_create の project にそのまま渡せる）
    if (op === "project.list") {
      if (!this.projects) throw new MemoError("プロジェクトは使えない", 404);
      const q = typeof a.q === "string" ? a.q.trim().toLowerCase() : "";
      return this.projects
        .all()
        .filter((p) => !q || p.name.toLowerCase().includes(q))
        .map((p) => ({ name: p.name, emoji: p.emoji, status: p.status, openTasks: p.openTasks }));
    }
    const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : undefined);
    const id = () => {
      const n = Number(a.id);
      if (!Number.isSafeInteger(n) || n <= 0) throw new MemoError("id が要る", 400);
      return n;
    };
    const tags = Array.isArray(a.tags) ? (a.tags as string[]) : undefined;
    const project = typeof a.project === "string" || a.project === null ? (a.project as string | null) : undefined;
    // ヘッダー画像のリンク（http(s) だけ。null か空で外す）
    const headerImage = typeof a.headerImage === "string" || a.headerImage === null ? (a.headerImage as string | null) : undefined;
    switch (op) {
      case "list":
        return this.memos.list({ q: str("q"), project: project === undefined ? null : (project ?? ""), tag: str("tag") ?? null, archived: a.archived === true, limit: Number(a.limit) || 50 });
      case "get": {
        const m = this.memos.get(id());
        if (!m) throw new MemoError("このメモは無い", 404);
        return m;
      }
      case "history": {
        return this.memos.history(id());
      }
      case "create":
        return this.memos.create({ title: str("title"), body: str("body"), project, tags, headerImage, parentId: typeof a.parentId === "number" && a.parentId > 0 ? a.parentId : null }, author);
      case "update": {
        const updated = this.memos.update(
          id(),
          { title: str("title"), body: str("body"), project, tags, headerImage, baseUpdatedAt: typeof a.baseUpdatedAt === "number" ? a.baseUpdatedAt : undefined },
          author,
        );
        if (a.parentId === null || typeof a.parentId === "number") return this.memos.setParent(updated.id, a.parentId === null ? null : a.parentId);
        return updated;
      }
      case "append":
        return this.memos.append(id(), str("text") ?? "", author);
      default:
        throw new MemoError(`知らない操作: ${op}`, 400);
    }
  }

  /** タスク（TASK-173）。見回りは upsert で登録する（同じ元は1件にまとまる）。判断（済み・不要など）はアプリから、オーナーだけ */
  private runTask(op: string, a: Record<string, unknown>, author: string): unknown {
    const tasks = this.tasks;
    if (!tasks) throw new TaskError("タスクは使えない", 404);
    const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : undefined);
    const id = () => {
      const n = Number(a.id);
      if (!Number.isSafeInteger(n) || n <= 0) throw new TaskError("id が要る", 400);
      return n;
    };
    // 番号（TASK-123）か数字の id から、タスクの id を引く
    const ref = (k: string) => {
      const v = a[k];
      if (typeof v === "string" && /^[A-Za-z]+-\d+$/.test(v)) {
        const t = tasks.byRef(v);
        if (!t) throw new TaskError(`このタスクは無い: ${v}`, 404);
        return t.id;
      }
      const n = Number(v);
      if (!Number.isSafeInteger(n) || n <= 0) throw new TaskError(`${k} が要る`, 400);
      return n;
    };
    switch (op) {
      case "upsert": {
        const eventAt = typeof a.eventAt === "number" ? a.eventAt : typeof a.eventAt === "string" ? Date.parse(a.eventAt) : null;
        const r = tasks.upsert(
          {
            source: str("source") ?? "",
            key: str("key") ?? "",
            title: str("title") ?? "",
            body: str("body"),
            kind: str("kind"),
            url: str("url") ?? null,
            propose: Array.isArray(a.propose) ? (a.propose as string[]).filter((x) => typeof x === "string") : [],
            choices: a.choices,
            project: str("project") ?? null,
            due: str("due") ?? null,
            eventAt: eventAt !== null && Number.isFinite(eventAt) ? eventAt : null,
            status: a.status === "todo" || a.status === "doing" ? "todo" : undefined,
          },
          author,
        );
        // 親を一緒に付ける（登録しなかったときは付けない）
        if (a.parent !== undefined && a.parent !== null && r.action !== "ignored") {
          const before = r.task.parentId;
          r.task = tasks.setParent(r.task.id, ref("parent"), author);
          if (r.action === "unchanged" && r.task.parentId !== before) r.action = "updated";
        }
        if (r.action !== "unchanged" && r.action !== "ignored") this.onTasks();
        return r;
      }
      case "parent": {
        // 親を付ける・外す（parent: null で外す）
        const t = tasks.setParent(ref("id"), a.parent === null ? null : ref("parent"), author);
        this.onTasks();
        return t;
      }
      case "link": {
        const kind = a.kind === "blocks" ? "blocks" : a.kind === "related" ? "related" : null;
        if (!kind) throw new TaskError("kind は blocks か related", 400);
        tasks.link(ref("a"), ref("b"), kind, a.on !== false, author);
        this.onTasks();
        return tasks.links(ref("a"));
      }
      case "links":
        return tasks.links(ref("id"));
      case "get": {
        // id は数字か番号（TASK-123）
        const t = typeof a.id === "string" && /^[A-Za-z]+-\d+$/.test(a.id) ? tasks.byRef(a.id) : tasks.get(id());
        if (!t) throw new TaskError("このタスクは無い", 404);
        // 返信欄（chat カード）に入っている文。エージェントが読んで書き換えられるように（reply_draft の mode）
        return { ...t, events: tasks.events(t.id), ...(this.replies ? { replyDraft: this.replies.get(t.id) } : {}) };
      }
      case "chat": {
        // agent カード（タスクごとのエージェントとの会話）の中身。ほかのエージェントの会話も読める（齟齬を防ぐため）。読むだけ
        const chat = this.chat;
        if (!chat?.enabled) throw new TaskError("agent カードの会話は使えない", 404);
        const taskId = id();
        const only = str("agent")?.toLowerCase();
        const session = Number(a.session) || null;
        const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 100);
        const agents = only ? [only] : chat.agentIds();
        return (async () => {
          const out: { agent: string; session: number; sessions: number; messages: { role: "user" | "assistant"; text: string }[] }[] = [];
          const errors: string[] = [];
          for (const agent of agents) {
            let count: number;
            try {
              count = chat.sessionCount(taskId, agent);
            } catch (e) {
              if (only) throw e;
              continue;
            }
            for (let n = 1; n <= Math.min(count, MAX_SESSIONS); n++) {
              if (session && n !== session) continue;
              try {
                const h = await chat.history(taskId, agent, n);
                const messages = h.items.flatMap((it) => ((it.kind === "user" || it.kind === "assistant") && it.text.trim() ? [{ role: it.kind, text: it.text.length > 2000 ? `${it.text.slice(0, 2000)}…（${it.text.length - 2000} 字省略）` : it.text }] : []));
                if (messages.length) out.push({ agent, session: n, sessions: count, messages: messages.slice(-limit) });
              } catch (e) {
                errors.push(`${agent}~${n}: ${e instanceof Error ? e.message : String(e)}`);
              }
            }
          }
          return { taskId, conversations: out, ...(errors.length ? { errors } : {}) };
        })();
      }
      case "find": {
        const src = String(str("source") ?? "").toLowerCase();
        const t = tasks.bySource(src, str("key") ?? "") ?? tasks.byLooseKey(src, str("key") ?? "");
        return t ? { ...t, events: tasks.events(t.id) } : null;
      }
      case "list": {
        const status = Array.isArray(a.status) ? (a.status as string[]).map((s) => (s === "dismissed" ? s : normalizeStatus(s))).filter((s): s is TaskStatus | "dismissed" => !!s) : undefined;
        return tasks.list({ status: status?.length ? status : undefined, source: str("source"), q: str("q"), limit: Number(a.limit) || 50 });
      }
      case "browser_open": {
        // タスクの画面に出るブラウザを開く（非同期）。見る・操作するのはオーナーだけ（エージェントは開く・閉じる・移るまで）
        if (!this.browser) throw new TaskError("ブラウザカードは使えない（サーバーに INKVAULT_BROWSER_CMD が無い）", 404);
        const t = tasks.get(ref("id"));
        if (!t) throw new TaskError("このタスクは無い", 404);
        const url = str("url") ?? "";
        const b = this.browser;
        return b
          .open(t.id, url)
          .then((info) => {
            tasks.comment(t.id, `ブラウザを開いた: ${info.url}`, author);
            this.onTasks();
            return { id: t.id, url: info.url, expiresAt: info.expiresAt, where: `タスク画面の「browser」タブ（#/todo/${t.id}）` };
          })
          .catch((e) => {
            throw e instanceof BrowserError ? new TaskError(e.message, e.status === 400 || e.status === 404 ? e.status : 409) : e;
          });
      }
      case "browser_close": {
        if (!this.browser) throw new TaskError("ブラウザカードは使えない", 404);
        const t = tasks.get(ref("id"));
        if (!t) throw new TaskError("このタスクは無い", 404);
        const b = this.browser;
        const was = b.get(t.id);
        return b.close(t.id, "エージェントが閉じた").then(() => {
          if (was) tasks.comment(t.id, "ブラウザを閉じた", author);
          this.onTasks();
          return { id: t.id, closed: !!was };
        });
      }
      case "image_upload": {
        // agent の発言に出す画像を預かる。返す markdown を発言の本文に書けば、agent カードに写真として出る。画像（JPEG・PNG・WebP・GIF）だけ・5MB まで
        const store = this.attachments;
        if (!store) throw new TaskError("画像の添付は使えない", 404);
        const t = tasks.get(ref("id"));
        if (!t) throw new TaskError("このタスクは無い", 404);
        const raw = str("data");
        if (!raw) throw new TaskError("data（画像の base64）が要る", 400);
        const b64 = raw.replace(/^data:[^;,]*;base64,/, "").replace(/\s+/g, "");
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new TaskError("data は base64 で渡す", 400);
        const data = new Uint8Array(Buffer.from(b64, "base64"));
        const name = str("name") ?? "image";
        return store
          .save({ kind: "task", owner: String(t.id), name, data, by: author })
          .then((att) => ({ id: att.id, url: `/api/attachments/${att.id}`, markdown: `![${att.name.replace(/[\[\]()]/g, "_")}](/api/attachments/${att.id})`, mime: att.mime, bytes: att.bytes }))
          .catch((e) => {
            throw e instanceof AttachmentError ? new TaskError(e.message, 400) : e;
          });
      }
      case "chat_attach": {
        // chat カード（返信欄）の宛先を付ける・付け替える・外す（ref: null か空で外す）。元（source）は変えない。送る道は画面だけのまま
        const t = tasks.get(ref("id"));
        if (!t) throw new TaskError("このタスクは無い", 404);
        if (a.ref !== null && typeof a.ref !== "string") throw new TaskError("ref は文字（Beeper は 120 か 120:24379、メールは personal:11045）。外すなら null", 400);
        const next = tasks.update(t.id, { chatRef: a.ref as string | null }, author);
        this.onTasks();
        return { id: next.id, chatRef: next.chatRef ?? null };
      }
      case "reply_draft": {
        // 返信の案を、タスクの chat カードの入力欄に入れる。送らない（送る道はアプリの画面にしかない）
        if (!this.replies) throw new TaskError("返信の下書きは使えない", 404);
        const t = tasks.get(ref("id"));
        if (!t) throw new TaskError("このタスクは無い", 404);
        if (!beeperChatOf(t) && !mailTargetOf(t)) throw new TaskError("返信先が決まらないタスク（Beeper は source が beeper で key が <チャット ID>:<メッセージ ID>、メールは source が mail で key が <アカウント名>:<メールの番号> の形のもの。それ以外は chat_attach で返信先を付けてから）", 400);
        // mode: set（置き換え。既定）・append（いまの案の後ろに足す）・replace（案の中の find を text に書き換える）・clear（取り下げる）
        const mode = str("mode") ?? "set";
        const cur = this.replies.get(t.id)?.text ?? "";
        const text = str("text") ?? "";
        let next: string;
        if (mode === "set") next = text;
        else if (mode === "clear") next = "";
        else if (mode === "append") next = cur ? `${cur}${cur.endsWith("\n") ? "" : "\n"}${text}` : text;
        else if (mode === "replace") {
          const find = str("find") ?? "";
          if (!find) throw new TaskError("replace には find（書き換える文）が要る", 400);
          if (!cur.includes(find)) throw new TaskError("いまの案に find の文が無い（task_get の replyDraft で読み直す）", 400);
          next = cur.replace(find, () => text);
        } else throw new TaskError("mode は set・append・replace・clear のどれか", 400);
        let draft;
        try {
          draft = this.replies.set(t.id, next, author);
        } catch (e) {
          throw new TaskError(e instanceof Error ? e.message : String(e), 400);
        }
        // 開いていなければ未読にして、新しい案があると分かるようにする
        tasks.comment(t.id, !draft ? "返信の案を取り下げた" : mode === "set" ? "返信の案を入力欄に入れた" : "返信の案を書き換えた", author);
        this.onTasks();
        return { id: t.id, draft };
      }
      case "comment": {
        // コメントは未読の印を立てるので、開いている画面にもすぐ届ける（status と同じ）
        const c = tasks.comment(id(), str("text") ?? "", author);
        this.onTasks();
        return c;
      }
      case "status": {
        const t = tasks.setStatusBy(ref("id"), str("status") ?? "", str("note") ?? "", author);
        this.onTasks();
        return t;
      }
      default:
        throw new TaskError(`知らない操作: task.${op}`, 400);
    }
  }
}
