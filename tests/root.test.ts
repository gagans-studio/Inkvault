import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { tailscaleEnv } from "../src/server/auth";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { RootClient } from "../src/server/root";
import { Store } from "../src/server/store";

const EMAIL = "owner@example.com";
const cfg = { ...config, allowedLogins: [EMAIL], devNoAuth: false, tailscaleSelfIps: ["100.64.0.1"] };
/** Tailscale の入口から来た、スマホの本人 */
const ME = { "Tailscale-User-Login": EMAIL, "X-Forwarded-For": "100.64.0.9" };
const PW = "hunter2-very-secret";

let dir = "";
let srv: Server | null = null;
afterEach(() => {
  srv?.close();
  srv = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** 偽の inkvault-rootd（app.sock）。受け取った行を記録し、reply の返事を返す */
function fakeRootd(reply: (req: Record<string, unknown>) => Record<string, unknown>) {
  dir = mkdtempSync(join(tmpdir(), "rootd-test-"));
  const sock = join(dir, "app.sock");
  const seen: Record<string, unknown>[] = [];
  srv = createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString();
      if (!buf.includes("\n")) return;
      const req = JSON.parse(buf.split("\n")[0]);
      seen.push(req);
      c.end(JSON.stringify(reply(req)) + "\n");
    });
  }).listen(sock);
  return { sock, seen };
}

async function appFor(sock: string) {
  const store = new Store(":memory:");
  const hub = new Hub(cfg, store, null);
  const raw = createApp(cfg, hub, store, ".", { rootd: new RootClient(sock, 2000) });
  // ふつうの道は Tailscale の入口（ソケット）から
  const app = { request: (path: string, init?: RequestInit) => raw.request(path, init, tailscaleEnv()) };
  const post = (path: string, headers: Record<string, string>, body: unknown) =>
    app.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { app, raw, post };
}


describe("本人確認の設定（アプリ側）", () => {
  test("セキュリティ: 本人だけ。決まった操作だけを inkvault-rootd に渡し、指紋の返事でも承認できる", async () => {
    const { sock, seen } = fakeRootd((r) => ({ ok: true, method: "password", passkeys: [], op: r.op }));
    const { app, post } = await appFor(sock);
    const by = `${EMAIL}（Tailscale）`;
    expect((await post("/api/root/security/password", {}, { password: PW, new_password: "x".repeat(12) })).status).toBe(403);
    expect((await post("/api/root/security/rm", ME, {})).status).toBe(404);
    expect(seen).toEqual([]);
    expect((await app.request("/api/root/security", { headers: ME })).status).toBe(200);
    await post("/api/root/security/challenge", ME, {});
    await post("/api/root/security/password", ME, { password: PW, new_password: "new-password-123" });
    await post("/api/root/security/method", ME, { method: "passkey", password: PW });
    await post("/api/root/security/passkey", ME, { register: { kind: "android" }, password: PW });
    await post("/api/root/security/passkey-delete", ME, { key_id: "k1", passkey: { challenge_id: "c" } });
    expect(seen).toEqual([
      { op: "security", by: undefined },
      { op: "auth_challenge", by },
      { op: "password_change", new_password: "new-password-123", password: PW, by },
      { op: "auth_method", method: "passkey", password: PW, by },
      { op: "passkey_register", register: { kind: "android" }, password: PW, by },
      { op: "passkey_delete", key_id: "k1", passkey: { challenge_id: "c" }, by },
    ].map((x) => JSON.parse(JSON.stringify(x))));
  });
  test("root 作業の承認・許可リスト・デプロイ保留の窓口は無い（画面ごと廃止）", async () => {
    const { sock, seen } = fakeRootd(() => ({ ok: true }));
    const { app, post } = await appFor(sock);
    for (const p of ["/api/root/requests", "/api/root/allowlists", "/api/root/deploy-held"]) expect((await app.request(p, { headers: ME })).status).toBe(404);
    for (const p of ["/api/root/run", "/api/root/allowlist/logins", "/api/root/deploy-held", "/api/root/requests/20261020010203-abcdef/approve"]) expect((await post(p, ME, { command: "id", password: PW })).status).toBe(404);
    expect(seen).toEqual([]);
  });
});
