// Inbox のカード・検索
import { ActError } from "../hub";
import type { SnoozeKind } from "../../shared/types";
import { filterHits } from "../search";
import type { RouteContext } from "./context";
import { memoIdOf } from "../../shared/memo-ref";

const SNOOZE_KINDS: SnoozeKind[] = ["3h", "morning", "week"];

export function cardsRoutes({ app, hub, tasks, memos }: RouteContext) {
  const fail = (e: unknown) => {
    const status: ActError["status"] = e instanceof ActError ? e.status : 500;
    return { status, body: { ok: false, error: e instanceof Error ? e.message : String(e) } };
  };

  app.post("/api/cards/:key/act", async (c) => {
    const body = await c.req.json<{ option?: string; text?: string; snooze?: string }>().catch(() => ({}) as { option?: string; text?: string; snooze?: string });
    if (!body.option) return c.json({ ok: false, error: "option が要る" }, 400);
    if (body.snooze && !SNOOZE_KINDS.includes(body.snooze as SnoozeKind)) return c.json({ ok: false, error: "snooze が不正" }, 400);
    try {
      hub.act(c.req.param("key"), body.option, body.text ?? "", "app", body.snooze as SnoozeKind | undefined);
      return c.json({ ok: true });
    } catch (e) {
      const r = fail(e);
      return c.json(r.body, r.status);
    }
  });

  // カードにコメントだけ書く（判断はしない）。タスクの記録に残す
  app.post("/api/cards/:key/comment", async (c) => {
    const text = (await c.req.json<{ text?: string }>().catch(() => ({}) as { text?: string })).text ?? "";
    if (!text.trim()) return c.json({ ok: false, error: "コメントが空" }, 400);
    try {
      hub.commentCard(c.req.param("key"), text);
      return c.json({ ok: true });
    } catch (e) {
      const r = fail(e);
      return c.json(r.body, r.status);
    }
  });

  app.get("/api/search", (c) => {
    const q = (c.req.query("q") ?? "").slice(0, 200);
    let hits = hub.find(q);
    // 番号（MEMO-9）そのものなら、そのメモを一番上に（アーカイブ済みも番号なら引ける）
    const memoId = memoIdOf(q);
    const memo = memoId !== null ? memos?.get(memoId) : null;
    if (memo) {
      const own = hits.find((h) => h.kind === "memo" && h.ref === String(memo.id));
      hits = [own ?? { kind: "memo", ref: String(memo.id), title: memo.title, snippet: `MEMO-${memo.id}`, at: memo.updatedAt }, ...hits.filter((h) => h !== own)];
    }
    const days = Number(c.req.query("days") ?? 0);
    const agent = c.req.query("agent") ?? "";
    const project = c.req.query("project") ?? "";
    return c.json(
      filterHits(hits, { since: days > 0 ? Date.now() - days * 86_400_000 : 0, agent, project }, {
        taskOf: (id) => tasks?.get(id) ?? null,
        memoOf: (id) => memos?.get(id) ?? null,
      }),
    );
  });

  app.post("/api/cards/:key/seen", (c) => {
    hub.markSeen(c.req.param("key"));
    return c.json({ ok: true });
  });
}
