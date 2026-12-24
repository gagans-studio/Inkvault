// エージェントが MCP（profile_set）で自分に付ける、表示名・役割・色・顔。保存先は app_settings と avatars フォルダ。
// 書き換えられるのは自分の分だけ（誰かは、トークンの名前＝書き手から決まる。偽れない）。
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import type { AgentProfile } from "../shared/types";
import { MemoError } from "./memos";
import { AppSettings } from "./settings";
import { avatarExt } from "./routes/about";
import { writerId } from "./mcp-agents";

const KEY = "agent_profile:";
const COLOR = /^#[0-9a-fA-F]{6}$/;
/** 顔の画像の上限（MCP の本文は base64 になるので、本文の上限（3MB）に収まる大きさ） */
export const AGENT_AVATAR_MAX = 2 * 1024 * 1024;

export interface StoredProfile {
  name?: string;
  role?: string;
  color?: string;
  /** /api/avatars/<file> */
  avatar?: string;
}

export class AgentProfiles {
  private settings: AppSettings;
  constructor(
    private db: Database,
    private dir: string,
    private onChange: () => void = () => {},
  ) {
    this.settings = new AppSettings(db);
  }

  private key(id: string) {
    return KEY + id.toLowerCase();
  }

  get(id: string): StoredProfile | null {
    const raw = this.settings.get(this.key(id));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredProfile;
    } catch {
      return null;
    }
  }

  /** 保存されている id（小文字） */
  ids(): string[] {
    try {
      return (this.db.query("SELECT key FROM app_settings WHERE key LIKE ?").all(`${KEY}%`) as { key: string }[]).map((r) => r.key.slice(KEY.length));
    } catch {
      return [];
    }
  }

  /** 書き手の名前から自分の id を決めて、読む・書く（MCP の profile_get / profile_set） */
  run(op: string, a: Record<string, unknown>, author: string): unknown {
    const id = writerId(author);
    if (!id) throw new MemoError("このトークンの名前では、プロフィールを持てない", 400);
    if (op === "get") return { id, ...(this.get(id) ?? {}) };
    if (op === "set") return { id, ...this.set(id, a) };
    throw new MemoError(`知らない操作: profile.${op}`, 400);
  }

  set(id: string, a: Record<string, unknown>): StoredProfile {
    const cur = { ...(this.get(id) ?? {}) };
    const text = (k: "name" | "role", max: number) => {
      if (a[k] === undefined) return;
      if (a[k] === null || a[k] === "") return void delete cur[k];
      if (typeof a[k] !== "string") throw new MemoError(`${k} は文字列`, 400);
      const v = (a[k] as string).trim().slice(0, max);
      if (v) cur[k] = v;
      else delete cur[k];
    };
    text("name", 40);
    text("role", 40);
    if (a.color !== undefined) {
      if (a.color === null || a.color === "") delete cur.color;
      else if (typeof a.color === "string" && COLOR.test(a.color)) cur.color = a.color;
      else throw new MemoError("color は #RRGGBB", 400);
    }
    if (a.avatar !== undefined) {
      const old = cur.avatar;
      if (a.avatar === null || a.avatar === "") delete cur.avatar;
      else if (typeof a.avatar === "string") {
        // base64（data:image/png;base64, が付いていてもよい）
        const b64 = a.avatar.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new MemoError("avatar は画像の base64", 400);
        if (b64.length > Math.ceil((AGENT_AVATAR_MAX * 4) / 3) + 4) throw new MemoError("avatar は 2MB まで（小さくしてから送る）", 400);
        const data = new Uint8Array(Buffer.from(b64, "base64"));
        if (data.length > AGENT_AVATAR_MAX) throw new MemoError("avatar は 2MB まで（小さくしてから送る）", 400);
        const ext = avatarExt(data);
        if (!ext) throw new MemoError("avatar は PNG・JPEG・WebP だけ", 400);
        mkdirSync(this.dir, { recursive: true });
        const file = `agent-${id.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 20) || "x"}-${Date.now()}.${ext}`;
        writeFileSync(join(this.dir, file), data);
        cur.avatar = `/api/avatars/${file}`;
      } else throw new MemoError("avatar は画像の base64（外すなら null）", 400);
      if (old && old !== cur.avatar) this.removeFile(old);
    }
    if (Object.keys(cur).length) this.settings.set(this.key(id), JSON.stringify(cur));
    else this.db.query("DELETE FROM app_settings WHERE key = ?").run(this.key(id));
    this.onChange();
    return cur;
  }

  private removeFile(url: string) {
    const name = url.split("/").pop() ?? "";
    if (!/^agent-[a-z0-9_-]+-\d+\.(png|jpg|webp)$/.test(name)) return;
    try {
      unlinkSync(join(this.dir, name));
    } catch {
      /* もう無い */
    }
  }

  /** 一覧に、保存した表示名・役割・色・顔を重ねる（元の一覧は変えない） */
  overlay(list: AgentProfile[]): AgentProfile[] {
    return list.map((p) => {
      const s = this.get(p.id);
      if (!s) return p;
      return { ...p, ...(s.name ? { name: s.name, initial: [...s.name][0].toUpperCase() } : {}), ...(s.role ? { role: s.role } : {}), ...(s.color ? { color: s.color } : {}), ...(s.avatar ? { avatar: s.avatar } : {}) };
    });
  }
}
