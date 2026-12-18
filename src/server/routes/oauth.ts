// MCP の OAuth の窓口。
//   /.well-known/oauth-protected-resource・oauth-authorization-server … 相手が最初に読む案内（認証なし）
//   POST /oauth/register … クライアントの自動登録（認証なし。許可はオーナーの画面でしか出ない）
//   GET・POST /oauth/authorize … 許可の画面（アプリのログインの内側。CSRF の守りも通常どおり）
//   POST /oauth/token … 許可コード＋PKCE をトークンに替える（認証なし）
import type { Context } from "hono";
import { baseUrl, OAuthError, tokenBase } from "../oauth";
import type { RouteContext } from "./context";

const FAIL_LIMIT = 30;
const FAIL_WINDOW_MS = 60_000;

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

function page(title: string, body: string, formAction = "'self'"): Response {
  const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.6 system-ui,sans-serif;background:#0d0d0f;color:#f3f1ec;margin:0;display:grid;place-items:center;min-height:100vh}main{max-width:30rem;padding:1.5rem}h1{font-size:1.2rem}code{background:#222;padding:.1rem .35rem;border-radius:4px;word-break:break-all}.box{border:1px solid #333;border-radius:12px;padding:1rem;margin:1rem 0}button{font:inherit;padding:.7rem 1.2rem;border-radius:10px;border:0;margin-right:.6rem;cursor:pointer}.ok{background:#fcee0a;color:#0d0d0f;font-weight:700}.no{background:#333;color:#f3f1ec}small{color:#9a9a9a}</style>
<main>${body}</main></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // アプリ全体は no-referrer だが、それだと、ブラウザがフォームの POST に Origin: null を付けて、CSRF の守り（sameOriginWrites）が断ってしまう
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}

const errorPage = (e: OAuthError) => {
  const r = page("許可できません", `<h1>許可できません</h1><p>${esc(e.message)}</p><small>${esc(e.code)}</small>`);
  return new Response(r.body, { status: e.status, headers: r.headers });
};

export function oauthRoutes(ctx: RouteContext) {
  const { app, cfg, oauth } = ctx;
  let fails: number[] = [];
  const base = (c: Context) => baseUrl(cfg.publicUrl, (n) => c.req.header(n), c.req.url);

  const protectedResource = (c: Context) => c.json({ resource: `${base(c)}/mcp`, authorization_servers: [base(c)], bearer_methods_supported: ["header"] });
  app.get("/.well-known/oauth-protected-resource", protectedResource);
  app.get("/.well-known/oauth-protected-resource/*", protectedResource);
  app.get("/.well-known/oauth-authorization-server", (c) =>
    c.json({
      issuer: base(c),
      authorization_endpoint: `${base(c)}/oauth/authorize`,
      token_endpoint: `${base(c)}/oauth/token`,
      registration_endpoint: `${base(c)}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    }),
  );

  const oauthJson = (c: Context, e: unknown) => {
    if (e instanceof OAuthError) return c.json({ error: e.code, error_description: e.message }, e.status as 400, { "Cache-Control": "no-store" });
    throw e;
  };

  app.post("/oauth/register", async (c) => {
    const b = await c.req.json<{ client_name?: unknown; redirect_uris?: unknown }>().catch(() => null);
    if (!b || typeof b !== "object") return c.json({ error: "invalid_client_metadata", error_description: "JSON の本文が必要" }, 400);
    try {
      const cl = oauth.register(b.client_name, b.redirect_uris);
      return c.json({ client_id: cl.id, client_name: cl.name, redirect_uris: cl.redirectUris, token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] }, 201, { "Cache-Control": "no-store" });
    } catch (e) {
      return oauthJson(c, e);
    }
  });

  const consent = (q: ReturnType<typeof oauth.validate>) => {
    const origin = new URL(q.redirectUri).origin;
    const hidden = (k: string, v: string) => `<input type="hidden" name="${k}" value="${esc(v)}">`;
    return page(
      "Inkvault への接続の許可",
      `<h1>「${esc(q.client.name)}」を許可しますか？</h1>
<p>このアプリが、Inkvault のメモとタスクを読み書きできるようになります。</p>
<div class="box"><small>戻り先</small><br><code>${esc(q.redirectUri)}</code></div>
<label for="writer"><small>書き手の名前（書いた記録に残ります。エージェントごとに変えてください）</small></label>
<input id="writer" name="writer" form="f" value="${esc(tokenBase(q.client.name))}" maxlength="32" pattern="[A-Za-z0-9._\\-]+" autocapitalize="none" autocorrect="off" required style="display:block;width:100%;box-sizing:border-box;margin:.3rem 0 1rem;padding:.6rem;border-radius:8px;border:1px solid #444;background:#1a1a1d;color:#f3f1ec;font:inherit">
<p><small>心当たりのない接続は「やめる」を押してください。許可すると、このアプリ専用のトークンが発行され、設定 → エージェントの一覧から、いつでも失効できます。</small></p>
<form id="f" method="post" action="/oauth/authorize">${hidden("client_id", q.client.id)}${hidden("redirect_uri", q.redirectUri)}${hidden("state", q.state)}${hidden("code_challenge", q.challenge)}${hidden("code_challenge_method", "S256")}${hidden("response_type", "code")}
<button class="ok" name="decision" value="allow">許可する</button><button class="no" name="decision" value="deny" formnovalidate>やめる</button></form>`,
      `'self' ${origin}`,
    );
  };

  app.get("/oauth/authorize", (c) => {
    try {
      return consent(oauth.validate(c.req.query()));
    } catch (e) {
      if (e instanceof OAuthError) return errorPage(e);
      throw e;
    }
  });

  app.post("/oauth/authorize", async (c) => {
    const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, string | undefined>;
    try {
      const q = oauth.validate(form);
      const to = new URL(q.redirectUri);
      if (form.decision === "allow") to.searchParams.set("code", oauth.issueCode(q.client.id, q.redirectUri, q.challenge, form.writer));
      else {
        to.searchParams.set("error", "access_denied");
        to.searchParams.set("error_description", "オーナーが許可しませんでした");
      }
      if (q.state) to.searchParams.set("state", q.state);
      return c.redirect(to.toString(), 303);
    } catch (e) {
      if (e instanceof OAuthError) return errorPage(e);
      throw e;
    }
  });

  app.post("/oauth/token", async (c) => {
    const now = Date.now();
    fails = fails.filter((t) => now - t < FAIL_WINDOW_MS);
    if (fails.length >= FAIL_LIMIT) return c.json({ error: "invalid_request", error_description: "失敗が続いたので少し待つ" }, 429, { "Cache-Control": "no-store" });
    const form = ((c.req.header("Content-Type") ?? "").includes("json") ? await c.req.json().catch(() => ({})) : await c.req.parseBody().catch(() => ({}))) as Record<string, string | undefined>;
    try {
      if (form.grant_type !== "authorization_code") throw new OAuthError("unsupported_grant_type", "grant_type は authorization_code だけ使えます");
      return c.json(oauth.exchange(form), 200, { "Cache-Control": "no-store", Pragma: "no-cache" });
    } catch (e) {
      fails.push(now);
      return oauthJson(c, e);
    }
  });
}
