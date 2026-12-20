// レポート・速さ・ウィジェット・メニューの数字
import type { NavBadges, Report, ReportSlide } from "../../shared/types";
import { reportText } from "../report";
import { PerfLog } from "../perf";
import type { RouteContext } from "./context";

export function reportsRoutes({ app, cfg, hub, store, rootd, tasks, memos, habits, cronReports }: RouteContext) {
  const nameOf = (id: string) => cfg.profiles.find((p) => p.id === id)?.name ?? (id === "me" ? cfg.ownerName : id);
  // レポート: タスク・自分のタスク・メモ・習慣・Inbox。データから組み立てる
  app.get("/api/report", (c) => {
    const slides: ReportSlide[] = [];
    if (tasks) {
      const t = tasks.summary();
      slides.push({ kind: "tasks", today: t.today, week: t.week, doing: t.doing });
      slides.push({ kind: "mine", items: t.mine });
    }
    const recent = memos?.list({}).memos.slice(0, 5) ?? [];
    if (recent.length) slides.push({ kind: "memos", items: recent.map((m) => ({ id: m.id, title: m.title, project: m.project, excerpt: m.excerpt, at: m.updatedAt })) });
    const hs = habits?.overview().habits ?? [];
    if (hs.length) slides.push({ kind: "habits", items: hs });
    if (cronReports) {
      const unread = cronReports.list({ unread: true, limit: 6 });
      if (unread.length)
        slides.unshift({
          kind: "watch",
          unread: cronReports.unreadCount(),
          alerts: cronReports.jobs().reduce((n, j) => n + j.alerts, 0),
          items: unread.map((r) => ({ id: r.id, job: r.job, title: r.title, status: r.status, runAt: r.runAt })),
        });
    }
    const inbox = hub.cards();
    slides.push({ kind: "waiting", items: inbox.slice(0, 4).map((x) => ({ key: x.key, agent: nameOf(x.agent), label: x.statusLabel, title: x.title })) });
    const now = Date.now();
    const r: Report = { at: now, hours: 24, slides };
    hub.search.upsert("report", new Date(now).toISOString().slice(0, 10), "レポート", reportText(r), now);
    return c.json(r);
  });

  // 下のメニューの数字: ホーム＝Inbox のカード＋root の承認待ち、ウォッチング＝止まっているカード、システム＝root の承認待ち
  // 速さの記録（設定の VPS に出す）
  let perfLog: PerfLog | null = null;
  const perf = () => (perfLog ??= new PerfLog(store.db));
  app.post("/api/perf", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    perf().add(b.name, b.via, b.ms);
    return c.json({ ok: true });
  });
  app.get("/api/perf", (c) => c.json(perf().summary()));

  // ホーム画面のウィジェット（APK、TASK-249）: Inbox の枚数と一番上の1枚だけ。軽く返す
  app.get("/api/widget", (c) => {
    const cards = hub.cards();
    const top = cards[0];
    const name = (id: string) => cfg.profiles.find((p) => p.id === id)?.name ?? (id === "me" ? cfg.ownerName : id);
    return c.json({
      count: cards.length,
      top: top ? { key: top.key, title: top.title, label: top.statusLabel, agent: name(top.agent), createdAt: top.createdAt, path: `#/card/${encodeURIComponent(top.key)}` } : null,
      at: Date.now(),
    });
  });

  app.get("/api/badges", async (c) => {
    const snap = hub.snapshot();
    let root = 0;
    if (rootd) {
      try {
        const r = (await rootd.call({ op: "list" })) as { requests?: { status: string }[] };
        root = (r.requests ?? []).filter((x) => x.status === "pending").length;
      } catch {
        /* 数字が出ないだけ */
      }
    }
    const badges: NavBadges = {
      home: snap.cards.length + root,
      system: root,
      watch: cronReports?.unreadCount() ?? 0,
    };
    return c.json(badges);
  });
}
