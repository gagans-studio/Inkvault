// MCP の OAuth（URL だけで繋ぐための窓口）。クライアントの自動登録・許可コード（PKCE 必須）・トークンの発行。
// 許可の画面はアプリのログイン（Tailscale の本人確認）の内側にある。ここで発行するのは、設定画面で発行するのと同じエージェントのトークン
// （名前はクライアント名。設定 → エージェントの一覧に並び、そこで失効できる）。期限は付けず、更新用のトークンも無い。
import { createHash, randomBytes } from "node:crypto";
import type { Database } from "bun:sqlite";
import { AgentTokenError, type AgentTokenStore } from "./agent-tokens";

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const CODE_TTL_MS = 5 * 60_000;
export const MAX_CLIENTS = 100;
const MAX_REDIRECTS = 5;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** 戻り先に使える住所: https か、手元（ループバック）への http。fragment・ユーザー情報つきは不可 */
export function isAllowedRedirect(u: string): boolean {
  if (u.length > 500) return false;
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK.has(url.hostname);
}

/** 登録した戻り先と同じか。手元への http だけ、ポートの違いを許す（相手が空きポートで待ち受けるため） */
export function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true;
  let g: URL;
  try {
    g = new URL(given);
  } catch {
    return false;
  }
  if (g.protocol !== "http:" || !LOOPBACK.has(g.hostname)) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return u.protocol === "http:" && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search;
    } catch {
      return false;
    }
  });
}

/** 画面に出すクライアント名（制御文字を除く） */
export const displayName = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60) || "（名前なし）";

/** トークンの名前にできる形（英数字と . _ -、32 字まで） */
export const tokenBase = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "oauth";

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
}

interface Pending {
  clientId: string;
  redirectUri: string;
  challenge: string;
  /** トークンの名前（書き手として記録される。許可の画面でオーナーが決める） */
  writer: string;
  exp: number;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export class OAuthStore {
  /** 許可コード。メモリだけに置き（5 分・1 回きり）、再起動で消える */
  private codes = new Map<string, Pending>();

  constructor(
    private db: Database,
    private tokens: AgentTokenStore,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        token_id INTEGER
      )
    `);
  }

  register(name: unknown, redirectUris: unknown, now = Date.now()): OAuthClient {
    if (!Array.isArray(redirectUris) || !redirectUris.length || redirectUris.length > MAX_REDIRECTS || !redirectUris.every((u) => typeof u === "string" && isAllowedRedirect(u))) {
      throw new OAuthError("invalid_redirect_uri", "redirect_uris は https か、手元（127.0.0.1・localhost）への http で、1〜5 個");
    }
    const n = displayName(typeof name === "string" ? name : "");
    const count = (this.db.query("SELECT COUNT(*) AS n FROM oauth_clients").get() as { n: number }).n;
    if (count >= MAX_CLIENTS) {
      // 一度もトークンを出していない古い登録から減らす
      this.db.query("DELETE FROM oauth_clients WHERE client_id IN (SELECT client_id FROM oauth_clients WHERE token_id IS NULL ORDER BY created_at LIMIT 20)").run();
      const left = (this.db.query("SELECT COUNT(*) AS n FROM oauth_clients").get() as { n: number }).n;
      if (left >= MAX_CLIENTS) throw new OAuthError("invalid_client_metadata", "登録できるクライアントがいっぱい", 429);
    }
    const id = `ivc_${randomBytes(16).toString("hex")}`;
    this.db.query("INSERT INTO oauth_clients (client_id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)").run(id, n, JSON.stringify(redirectUris), now);
    return { id, name: n, redirectUris: redirectUris as string[] };
  }

  client(id: string): OAuthClient | null {
    const r = this.db.query("SELECT client_id, name, redirect_uris FROM oauth_clients WHERE client_id = ?").get(id) as { client_id: string; name: string; redirect_uris: string } | null;
    return r ? { id: r.client_id, name: r.name, redirectUris: JSON.parse(r.redirect_uris) as string[] } : null;
  }

  /** 許可の画面・決定の両方で、依頼の中身を確かめる（形の違いは画面にエラーを出し、戻り先へは返さない） */
  validate(q: Record<string, string | undefined>): { client: OAuthClient; redirectUri: string; state: string; challenge: string } {
    const client = q.client_id ? this.client(q.client_id) : null;
    if (!client) throw new OAuthError("invalid_client", "このクライアントは登録されていません");
    const redirectUri = q.redirect_uri ?? "";
    if (!redirectMatches(client.redirectUris, redirectUri)) throw new OAuthError("invalid_request", "戻り先（redirect_uri）が登録と違います");
    if (q.response_type !== "code") throw new OAuthError("unsupported_response_type", "response_type は code だけ使えます");
    const challenge = q.code_challenge ?? "";
    if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new OAuthError("invalid_request", "PKCE（code_challenge・S256）が必要です");
    const state = q.state ?? "";
    if (state.length > 500) throw new OAuthError("invalid_request", "state が長すぎます");
    return { client, redirectUri, state, challenge };
  }

  issueCode(clientId: string, redirectUri: string, challenge: string, writer?: string, now = Date.now()): string {
    for (const [k, v] of this.codes) if (v.exp < now) this.codes.delete(k);
    const code = randomBytes(32).toString("hex");
    const client = this.client(clientId);
    this.codes.set(sha(code), { clientId, redirectUri, challenge, writer: tokenBase(writer?.trim() || client?.name || ""), exp: now + CODE_TTL_MS });
    return code;
  }

  /** コードをトークンに替える。コードは使えても使えなくても 1 回で消える。前に出したこのクライアントのトークンは失効させる */
  exchange(q: { code?: string; client_id?: string; redirect_uri?: string; code_verifier?: string }, now = Date.now()): { access_token: string; token_type: "Bearer" } {
    const key = sha(q.code ?? "");
    const p = this.codes.get(key);
    this.codes.delete(key);
    if (!p || p.exp < now) throw new OAuthError("invalid_grant", "コードが無効か、期限切れです");
    if (p.clientId !== q.client_id || p.redirectUri !== q.redirect_uri) throw new OAuthError("invalid_grant", "コードの発行先と違います");
    const v = q.code_verifier ?? "";
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(v) || b64url(createHash("sha256").update(v).digest()) !== p.challenge) throw new OAuthError("invalid_grant", "code_verifier が合いません");
    const client = this.client(p.clientId);
    if (!client) throw new OAuthError("invalid_grant", "クライアントが無くなっています");
    const prev = this.db.query("SELECT token_id FROM oauth_clients WHERE client_id = ?").get(client.id) as { token_id: number | null } | null;
    if (prev?.token_id != null) this.tokens.revoke(prev.token_id, now);
    const base = p.writer;
    let issued: ReturnType<AgentTokenStore["create"]> | null = null;
    for (let i = 1; i <= 9 && !issued; i++) {
      try {
        issued = this.tokens.create(i === 1 ? base : `${base.slice(0, 30)}-${i}`, now);
      } catch (e) {
        if (!(e instanceof AgentTokenError) || !e.message.includes("もう使っている")) throw new OAuthError("server_error", e instanceof Error ? e.message : String(e), 500);
      }
    }
    if (!issued) throw new OAuthError("server_error", "トークンの名前が決まりません", 500);
    this.db.query("UPDATE oauth_clients SET token_id = ? WHERE client_id = ?").run(issued.id, client.id);
    return { access_token: issued.token, token_type: "Bearer" };
  }
}

/** このアプリの住所（INKVAULT_PUBLIC_URL。無ければ、入口が付けた元のホスト名） */
export function baseUrl(publicUrl: string, header: (name: string) => string | undefined, reqUrl: string): string {
  if (publicUrl) return publicUrl.replace(/\/+$/, "");
  const fwd = header("X-Forwarded-Host");
  return fwd ? `https://${fwd}` : new URL(reqUrl).origin;
}
