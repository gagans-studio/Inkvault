// レポートの検索用の平文
import type { Report } from "../shared/types";

export function reportText(r: Report): string {
  return r.slides
    .map((s) => {
      switch (s.kind) {
        case "tasks":
          return `今日 ${s.today.length} 件・今週 ${s.week.length} 件\n${[...s.today, ...s.week].map((t) => t.title).join("\n")}`;
        case "mine":
          return s.items.map((t) => t.title).join("\n");
        case "memos":
          return s.items.map((m) => m.title).join("\n");
        case "habits":
          return s.items.map((h) => `${h.name} ${h.streak}日`).join("\n");
        case "watch":
          return `未読の定期報告 ${s.unread} 件\n${s.items.map((i) => `${i.job}: ${i.title}`).join("\n")}`;
        case "waiting":
          return `Inbox ${s.items.length} 件\n${s.items.map((i) => `${i.agent} ${i.label}: ${i.title}`).join("\n")}`;
      }
    })
    .join("\n");
}
