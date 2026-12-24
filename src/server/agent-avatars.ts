// エージェントの顔: Hermes（hermes agents / デスクトップ）で設定した顔の画像を、そのまま使う。
// 置き場所は Hermes の持ち物: default は <HERMES_HOME>/assets/avatar.*、ほかは <HERMES_HOME>/profiles/<id>/assets/avatar.*。
// 顔を変えたら（ファイルの更新時刻が変わったら）URL が変わるので、アプリの画面も自然に替わる。無ければ、INKVAULT_PROFILES に書いた顔・頭文字の丸にもどる。
import { statSync } from "node:fs";
import { join } from "node:path";
import { type AgentProfile, CLAUDE_AGENT } from "../shared/types";

export const AGENT_AVATAR_EXT = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" } as const;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** その id の Hermes の顔のファイル（無ければ null） */
export function hermesAvatarFile(hermesHome: string, id: string): { path: string; mtimeMs: number; type: string } | null {
  if (!hermesHome || !ID_RE.test(id)) return null;
  const dir = id === "default" ? join(hermesHome, "assets") : join(hermesHome, "profiles", id, "assets");
  for (const [ext, type] of Object.entries(AGENT_AVATAR_EXT)) {
    const path = join(dir, `avatar.${ext}`);
    try {
      const st = statSync(path);
      if (st.isFile() && st.size > 0 && st.size <= 5_000_000) return { path, mtimeMs: st.mtimeMs, type };
    } catch {
      /* 無い */
    }
  }
  return null;
}

const original = new WeakMap<AgentProfile, string | undefined>();

/** プロファイルの顔を Hermes のものに合わせる（Hermes で動くものだけ）。変わったものがあれば true */
export function syncAgentAvatars(profiles: AgentProfile[], hermesHome: string): boolean {
  let changed = false;
  for (const p of profiles) {
    if (p.runtime === "claude-code" || p.id === CLAUDE_AGENT) continue;
    if (!original.has(p)) original.set(p, p.avatar);
    const f = hermesAvatarFile(hermesHome, p.id);
    const next = f ? `/api/agent-avatar/${encodeURIComponent(p.id)}?v=${Math.round(f.mtimeMs)}` : original.get(p);
    if (next !== p.avatar) {
      p.avatar = next;
      changed = true;
    }
  }
  return changed;
}
