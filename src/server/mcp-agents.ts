// MCP でつながっているエージェントも、エージェントの一覧に出す。
// INKVAULT_PROFILES は手で書く一覧なので、あとから MCP でつないだもの（トークンの名前・OAuth の書き手）は載らない。
// 実際に書き込みをしている名前（トークン・タスクの作成者・メモの書き手）から一覧を補い、顔は Hermes の同じ id のものを使う。
import type { Database } from "bun:sqlite";
import { type AgentProfile, CLAUDE_AGENT, findProfile } from "../shared/types";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** アプリ自身・外の仕組み・取り込みなど、エージェントではない書き手 */
const NOT_AGENT = new Set(["app", "me", "github", "kanban", "system", "oauth", CLAUDE_AGENT]);
const COLORS = ["#8FB8FF", "#E8A27C", "#7FD8C6", "#F2C98A", "#B79CE8", "#9BD27F", "#F29FB5", "#7FB6D8"];

const colorOf = (id: string) => {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
};

/** 書き手の名前 → エージェントの id。「hermes/reki」なら後ろの reki。エージェントでなければ null */
export function writerId(name: string): string | null {
  if (!name || name.startsWith("imported:")) return null;
  const last = name.split("/").filter(Boolean).pop() ?? "";
  if (NOT_AGENT.has(last.toLowerCase()) || !ID_RE.test(last)) return null;
  return last;
}

/** いま書き込みをしている名前（トークン・タスクの作成者・メモの書き手）。表を作る前でも壊れない */
export function writerNames(db: Database): string[] {
  const out = new Set<string>();
  for (const sql of [
    "SELECT DISTINCT name AS n FROM agent_tokens WHERE revoked_at IS NULL",
    "SELECT DISTINCT created_by AS n FROM tasks",
    "SELECT DISTINCT author AS n FROM memos",
  ]) {
    try {
      for (const r of db.query(sql).all() as { n: string }[]) out.add(r.n);
    } catch {
      /* まだ表が無い */
    }
  }
  return [...out];
}

/** 一覧（known）に無い書き手を、エージェントとして足したもの（known は変えない） */
export function mcpAgents(known: AgentProfile[], names: string[]): AgentProfile[] {
  const out: AgentProfile[] = [];
  for (const n of names.sort()) {
    const id = writerId(n);
    if (!id || findProfile(known, id) || findProfile(out, id)) continue;
    out.push({ id, name: id, initial: [...id][0].toUpperCase(), color: colorOf(id), role: "MCP" });
  }
  return out;
}
