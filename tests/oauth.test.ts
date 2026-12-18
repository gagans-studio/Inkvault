import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { createApp } from "../src/server/app";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoSpool } from "../src/server/memo-spool";
import { MemoStore } from "../src/server/memos";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { CODE_TTL_MS, isAllowedRedirect, OAuthStore, redirectMatches, tokenBase } from "../src/server/oauth";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const REDIRECT = "http://127.0.0.1:27891/callback";

function setup(devNoAuth = true) {
  const config = { ...base, devNoAuth, agentTokens: "", publicUrl: "https://vps.example.ts.net:8443" };
  const store = new Store(":memory:");
  const memos = new MemoStore(store.db);
  const tasks = new TaskStore(store.db, "TASK");
  const spool = new MemoSpool(memos, "/nonexistent", new Map(), tasks);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, agentRun: (op, a, w) => spool.run(op, a, w) });
  const json = (path: string, body: unknown) => app.request(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  const form = (path: string, body: Record<string, string>) => app.request(path, { method: "POST", body: new URLSearchParams(body).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  const register = async (name = "Hermes Agent", uris: string[] = [REDIRECT]) => ((await (await json("/oauth/register", { client_name: name, redirect_uris: uris })).json()) as { client_id: string }).client_id;
  const pkce = () => {
    const verifier = b64url(randomBytes(32));
    return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
  };
  const authQuery = (clientId: string, challenge: string, extra: Record<string, string> = {}) => new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", ...extra });
  /** 許可の画面で「許可する」まで進み、戻り先に付いた code を返す */
  const allow = async (clientId: string, challenge: string, decision = "allow", writer?: string) => {
    const r = await form("/oauth/authorize", { response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", decision, ...(writer === undefined ? {} : { writer }) });
    expect(r.status).toBe(303);
    return new URL(r.headers.get("Location")!);
  };
  const token = (body: Record<string, string>) => form("/oauth/token", { grant_type: "authorization_code", ...body });
  return { app, json, form, register, pkce, authQuery, allow, token };
}

describe("OAuth の部品", () => {
  test("戻り先: https と手元の http だけ。手元はポートが違っても同じ戻り先", () => {
    expect(isAllowedRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirect("http://127.0.0.1:5555/cb")).toBe(true);
    expect(isAllowedRedirect("http://localhost/cb")).toBe(true);
    for (const bad of ["http://example.com/cb", "javascript:alert(1)", "myapp://cb", "https://u:p@example.com/", "https://example.com/#x", "not a url"]) expect(isAllowedRedirect(bad)).toBe(false);
    expect(redirectMatches(["http://127.0.0.1:1111/cb"], "http://127.0.0.1:2222/cb")).toBe(true);
    expect(redirectMatches(["http://127.0.0.1:1111/cb"], "http://127.0.0.1:2222/other")).toBe(false);
    expect(redirectMatches(["https://a.example/cb"], "https://a.example:444/cb")).toBe(false); // 手元以外はポートも一致
    expect(tokenBase("Hermes Agent (dev)")).toBe("Hermes-Agent-dev");
    expect(tokenBase("日本語")).toBe("oauth");
  });
});

describe("OAuthStore（時間）", () => {
  test("許可コードは 5 分で切れる（切れたあとは、正しい verifier でも使えない）", () => {
    const db = new Store(":memory:").db;
    const o = new OAuthStore(db, new AgentTokenStore(db));
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash("sha256").update(verifier).digest());
    const c = o.register("t", [REDIRECT]);
    const q = { client_id: c.id, redirect_uri: REDIRECT, code_verifier: verifier };
    const fresh = o.issueCode(c.id, REDIRECT, challenge, undefined, 1000);
    expect(o.exchange({ code: fresh, ...q }, 1000 + CODE_TTL_MS - 1).token_type).toBe("Bearer");
    const old = o.issueCode(c.id, REDIRECT, challenge, undefined, 1000);
    expect(() => o.exchange({ code: old, ...q }, 1000 + CODE_TTL_MS + 1)).toThrow("期限切れ");
  });
});

describe("OAuth の流れ", () => {
  test("案内: 保護対象と認可サーバーの住所は INKVAULT_PUBLIC_URL から。MCP の 401 が案内をたどらせる", async () => {
    const { app } = setup(false); // ログインなし（Tailscale の印なし）でも読める
    const pr = (await (await app.request("/.well-known/oauth-protected-resource/mcp")).json()) as { resource: string; authorization_servers: string[] };
    expect(pr.resource).toBe("https://vps.example.ts.net:8443/mcp");
    expect(pr.authorization_servers).toEqual(["https://vps.example.ts.net:8443"]);
    const as = (await (await app.request("/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
    expect(as.token_endpoint).toBe("https://vps.example.ts.net:8443/oauth/token");
    expect(as.registration_endpoint).toBe("https://vps.example.ts.net:8443/oauth/register");
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    const r = await app.request("/mcp", { method: "POST", body: "{}" }); // 鍵が 0 個・ヘッダーなし
    expect(r.status).toBe(401);
    expect(r.headers.get("WWW-Authenticate")).toBe('Bearer resource_metadata="https://vps.example.ts.net:8443/.well-known/oauth-protected-resource/mcp"');
  });

  test("許可の画面はログインの内側（登録とトークンは認証なしで通る）", async () => {
    const { app, register, pkce, authQuery, json } = setup(false);
    expect((await json("/oauth/register", { client_name: "x", redirect_uris: [REDIRECT] })).status).toBe(201);
    const id = await register();
    expect((await app.request(`/oauth/authorize?${authQuery(id, pkce().challenge)}`)).status).toBe(403);
    expect((await app.request("/oauth/authorize", { method: "POST", body: "decision=allow", headers: { "Content-Type": "application/x-www-form-urlencoded" } })).status).toBe(403);
  });

  test("登録→許可の画面→許可→トークン→MCP で書ける。書き手はクライアント名で、設定の一覧に出て失効できる", async () => {
    const { app, register, pkce, authQuery, allow, token } = setup();
    const id = await register("Hermes Agent");
    const { verifier, challenge } = pkce();
    const html = await (await app.request(`/oauth/authorize?${authQuery(id, challenge)}`)).text();
    expect(html).toContain("Hermes Agent");
    expect(html).toContain(REDIRECT);
    const back = await allow(id, challenge);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("st-1");
    const t = await token({ code: back.searchParams.get("code")!, client_id: id, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(t.status).toBe(200);
    expect(t.headers.get("Cache-Control")).toBe("no-store");
    const { access_token, token_type } = (await t.json()) as { access_token: string; token_type: string };
    expect(token_type).toBe("Bearer");
    expect(access_token).toMatch(/^ivk_[0-9a-f]{64}$/);
    const r = await app.request("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memo_create", arguments: { title: "OAuth で書いた" } } }), headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" } });
    expect(r.status).toBe(200);
    const list = (await (await app.request("/api/tokens")).json()) as { tokens: { id: number; name: string }[] };
    expect(list.tokens.map((x) => x.name)).toEqual(["Hermes-Agent"]);
    expect((await app.request(`/api/tokens/${list.tokens[0].id}`, { method: "DELETE" })).status).toBe(200);
    expect((await app.request("/mcp", { method: "POST", body: "{}", headers: { Authorization: `Bearer ${access_token}` } })).status).toBe(401);
  });

  test("書き手の名前は許可の画面で決める（既定はクライアント名）。使えない文字は直され、空ならクライアント名になる。同じクライアントで許可し直すと名前を変えられる", async () => {
    const { app, register, pkce, authQuery, allow, token } = setup();
    const id = await register("Hermes Agent");
    const { verifier, challenge } = pkce();
    const html = await (await app.request(`/oauth/authorize?${authQuery(id, challenge)}`)).text();
    expect(html).toContain('name="writer"');
    expect(html).toContain('value="Hermes-Agent"');
    const names = async () => ((await (await app.request("/api/tokens")).json()) as { tokens: { name: string }[] }).tokens.map((t) => t.name);
    const grant = async (writer?: string) => {
      const code = (await allow(id, challenge, "allow", writer)).searchParams.get("code")!;
      expect((await token({ code, client_id: id, redirect_uri: REDIRECT, code_verifier: verifier })).status).toBe(200);
    };
    await grant("reki");
    expect(await names()).toEqual(["reki"]);
    await grant("  mica/ <b> ");
    expect(await names()).toEqual(["mica-b"]); // 前の reki は失効（同じクライアントは 1 本だけ）
    await grant("");
    expect(await names()).toEqual(["Hermes-Agent"]);
    // 別のクライアントが同じ名前を選ぶと、番号が付く（書き手が混ざらない）
    const id2 = await register("Hermes Agent");
    const code = (await allow(id2, challenge, "allow", "Hermes-Agent")).searchParams.get("code")!;
    await token({ code, client_id: id2, redirect_uri: REDIRECT, code_verifier: verifier });
    expect((await names()).sort()).toEqual(["Hermes-Agent", "Hermes-Agent-2"]);
  });

  test("コードは 1 回きり。verifier が違う・別のクライアント・別の戻り先は断る", async () => {
    const { register, pkce, allow, token, app, form } = setup();
    const id = await register();
    const other = await register("Other");
    const { verifier, challenge } = pkce();
    const code = async () => (await allow(id, challenge)).searchParams.get("code")!;
    const ok = { client_id: id, redirect_uri: REDIRECT, code_verifier: verifier };
    const c1 = await code();
    expect((await token({ code: c1, ...ok })).status).toBe(200);
    const again = await token({ code: c1, ...ok });
    expect(again.status).toBe(400);
    expect(((await again.json()) as { error: string }).error).toBe("invalid_grant");
    expect((await token({ code: await code(), ...ok, code_verifier: pkce().verifier })).status).toBe(400); // verifier 違い（コードは消費される）
    expect((await token({ code: await code(), ...ok, client_id: other })).status).toBe(400);
    expect((await token({ code: await code(), ...ok, redirect_uri: "http://127.0.0.1:1/callback" })).status).toBe(400);
    expect((await token({ code: "nothing", ...ok })).status).toBe(400);
    expect(((await (await form("/oauth/token", { grant_type: "password", ...ok })).json()) as { error: string }).error).toBe("unsupported_grant_type");
    void app;
  });

  test("もう一度許可すると、前のトークンは失効し、同じ名前で 1 本だけ残る。別のクライアントが同名でも共存できる", async () => {
    const { app, register, pkce, allow, token } = setup();
    const grant = async (id: string) => {
      const { verifier, challenge } = pkce();
      const code = (await allow(id, challenge)).searchParams.get("code")!;
      return ((await (await token({ code, client_id: id, redirect_uri: REDIRECT, code_verifier: verifier })).json()) as { access_token: string }).access_token;
    };
    const id = await register("Hermes");
    const first = await grant(id);
    const second = await grant(id);
    const names = async () => ((await (await app.request("/api/tokens")).json()) as { tokens: { name: string }[] }).tokens.map((t) => t.name);
    expect(await names()).toEqual(["Hermes"]);
    const call = (t: string) => app.request("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), headers: { Authorization: `Bearer ${t}` } });
    expect((await call(first)).status).toBe(401);
    expect((await call(second)).status).toBe(200);
    await grant(await register("Hermes"));
    expect((await names()).sort()).toEqual(["Hermes", "Hermes-2"]);
  });

  test("許可の画面の入口チェック: PKCE なし・登録にない戻り先・知らないクライアントはエラー画面（戻り先へは返さない）", async () => {
    const { app, register, pkce, authQuery, form } = setup();
    const id = await register();
    const { challenge } = pkce();
    const status = async (q: URLSearchParams) => (await app.request(`/oauth/authorize?${q}`)).status;
    expect(await status(authQuery(id, challenge))).toBe(200);
    expect(await status(authQuery(id, challenge, { code_challenge_method: "plain" }))).toBe(400);
    expect(await status(authQuery(id, "short"))).toBe(400);
    expect(await status(authQuery(id, challenge, { redirect_uri: "https://evil.example/cb" }))).toBe(400);
    expect(await status(authQuery(id, challenge, { response_type: "token" }))).toBe(400);
    expect(await status(authQuery("ivc_nope", challenge))).toBe(400);
    const r = await form("/oauth/authorize", { client_id: id, redirect_uri: "https://evil.example/cb", code_challenge: challenge, code_challenge_method: "S256", response_type: "code", decision: "allow" });
    expect(r.status).toBe(400); // 決定の POST でも同じ確かめ（画面を通さず直接送られても、登録にない戻り先へは飛ばない）
  });

  test("「やめる」は access_denied で戻る。画面の文字は HTML エスケープされ、CSP は戻り先だけに開く", async () => {
    const { app, register, pkce, authQuery, allow } = setup();
    const id = await register('<script>alert("x")</script>');
    const { challenge } = pkce();
    const res = await app.request(`/oauth/authorize?${authQuery(id, challenge)}`);
    const html = await res.text();
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(res.headers.get("Content-Security-Policy")).toContain("form-action 'self' http://127.0.0.1:27891;");
    // ブラウザは Referrer-Policy が no-referrer だと、フォームの POST に Origin: null を付ける。それは CSRF の守りに断られるので、画面だけ same-origin にしてある
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
    const post = (origin: string) => app.request("/oauth/authorize", { method: "POST", body: "decision=deny", headers: { "Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": "same-origin", Origin: origin, Host: "app.example" } });
    expect((await post("null")).status).toBe(403);
    expect((await post("http://app.example")).status).toBe(400); // 守りは通り、中身（パラメーター不足）で断られる
    const back = await allow(id, challenge, "deny");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("code")).toBeNull();
  });

  test("登録の入口: 戻り先の形が悪い・空・多すぎるものは断る。上限に達したら古い未使用から減らす", async () => {
    const { json } = setup();
    for (const uris of [[], ["http://example.com/cb"], "https://a.example/cb", Array.from({ length: 6 }, (_, i) => `https://a.example/${i}`)]) {
      const r = await json("/oauth/register", { client_name: "x", redirect_uris: uris });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe("invalid_redirect_uri");
    }
    expect((await json("/oauth/register", "not an object")).status).toBe(400);
    for (let i = 0; i < 105; i++) expect((await json("/oauth/register", { client_name: `c${i}`, redirect_uris: [REDIRECT] })).status).toBe(201);
  });
});
