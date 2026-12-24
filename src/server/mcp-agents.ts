// MCP でつながっているエージェントも、エージェントの一覧に出す。
// エージェントの一覧は、MCP でつながっている名前（取り消していないトークン）だけから作る。
// 表示名・役割・色・顔は、エージェント自身が MCP の profile_set で付ける（agent-profiles.ts）。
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

/** MCP でつながっている名前＝取り消していないトークンの名前（OAuth でつないだものも、トークンとして残る）。表を作る前でも壊れない。
 * 過去にタスクやメモを書いた名前（旧い連携・取り込み・アプリ）は含めない */
export function tokenNames(db: Database): string[] {
  try {
    return (db.query("SELECT DISTINCT name AS n FROM agent_tokens WHERE revoked_at IS NULL").all() as { n: string }[]).map((r) => r.n);
  } catch {
    return [];
  }
}

/** 一覧（known）に無い名前を、エージェントとして足したもの（known は変えない） */
export function mcpAgents(known: AgentProfile[], names: string[]): AgentProfile[] {
  const out: AgentProfile[] = [];
  for (const n of names.sort()) {
    const id = writerId(n);
    if (!id || findProfile(known, id) || findProfile(out, id)) continue;
    out.push({ id, name: id, initial: [...id][0].toUpperCase(), color: colorOf(id), role: "MCP" });
  }
  return out;
}
