import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { AgentOps } from "../src/server/agent-ops";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { createApp } from "../src/server/app";
import { tailscaleEnv } from "../src/server/auth";
import { BrowserError, BrowserSessions, checkUrl, commandLauncher, isBlockedIp, type CdpLike } from "../src/server/browser";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { containedRect, remaining, toViewPoint } from "../src/web/browser-view";

const PUBLIC = async () => ["93.184.216.34"];

describe("行かせてはいけないアドレス", () => {
  test("内側の IP はぜんぶ止める（IPv4・IPv6・IPv4 写し・Tailscale・メタデータ）", () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "[::1]", "999.1.1.1", "not-an-ip"]) expect(isBlockedIp(ip)).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.63.0.1", "2606:4700:4700::1111"]) expect(isBlockedIp(ip)).toBe(false);
  });

  test("URL: http / https の公開アドレスだけ通る", async () => {
    expect(await checkUrl("https://example.com/a?b=1", PUBLIC)).toBe("https://example.com/a?b=1");
    for (const u of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "ftp://example.com", "chrome://settings", "about:blank", "", "not a url", "https://u:p@example.com/", "http://localhost:8080", "http://127.0.0.1/", "http://[::1]/", "http://169.254.169.254/latest", "http://100.64.0.9/", "http://intranet/", "http://printer.local/", "http://foo.ts.net/", "http://2130706433/"]) {
      await expect(checkUrl(u, PUBLIC)).rejects.toBeInstanceOf(BrowserError);
    }
  });

  test("名前が内側のアドレスに解決されるもの（DNS を使った迂回）も止める", async () => {
    await expect(checkUrl("https://evil.example.com/", async () => ["127.0.0.1"])).rejects.toThrow("内側");
    await expect(checkUrl("https://evil.example.com/", async () => ["93.184.216.34", "10.0.0.1"])).rejects.toThrow("内側");
    await expect(checkUrl("https://nx.example.com/", async () => { throw new Error("ENOTFOUND"); })).rejects.toThrow("見つからない");
  });
});

/** 偽のブラウザ。送られた命令を記録し、画面の知らせ・遷移を自分で起こせる */
function fakeLauncher() {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  let handler: (m: string, p: Record<string, unknown>) => void = () => {};
  let closer: () => void = () => {};
  let stops = 0;
  let launches = 0;
  const cdp: CdpLike = {
    async send(method, params = {}) {
      sent.push({ method, params });
      return method === "Runtime.evaluate" ? { result: { value: "ページの題" } } : {};
    },
    on: (fn) => (handler = fn),
    onClose: (fn) => (closer = fn),
    close: () => {},
  };
  return {
    launch: async () => {
      launches++;
      return { cdp, stop: async () => void stops++ };
    },
    sent,
    emit: (m: string, p: Record<string, unknown> = {}) => handler(m, p),
    crash: () => closer(),
    stops: () => stops,
    launches: () => launches,
  };
}
const flush = () => new Promise((r) => setTimeout(r, 5));

describe("ブラウザのセッション", () => {
  test("開く: 画面の流れを始めて、URL へ移る。同じタスクで開き直しても1つだけ", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    const info = await b.open(1, "https://example.com/");
    expect(info.url).toBe("https://example.com/");
    expect(f.sent.map((s) => s.method)).toEqual(["Page.enable", "Page.setDownloadBehavior", "Emulation.setDeviceMetricsOverride", "Page.startScreencast", "Page.navigate"]);
    expect(f.sent[1].params).toEqual({ behavior: "deny" });
    await b.open(1, "https://example.org/");
    expect(f.launches()).toBe(1);
    expect(f.sent.at(-1)).toEqual({ method: "Page.navigate", params: { url: "https://example.org/" } });
    await b.closeAll();
  });

  test("内側の URL では、ブラウザを起動しない", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await expect(b.open(1, "http://127.0.0.1:8643/")).rejects.toBeInstanceOf(BrowserError);
    expect(f.launches()).toBe(0);
  });

  test("同時に開ける数に上限", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC, max: 1 });
    await b.open(1, "https://example.com/");
    await expect(b.open(2, "https://example.com/")).rejects.toThrow("上限");
    await b.closeAll();
  });

  test("画面: 流れてきた1枚を見ている人へ渡し、受け取ったと返す。あとから見はじめた人にも直近の1枚", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://example.com/");
    const got: string[] = [];
    b.subscribe(1, (e) => e.type === "frame" && got.push(e.data));
    f.emit("Page.screencastFrame", { data: "AAAA", sessionId: 7 });
    await flush();
    expect(got).toEqual(["AAAA"]);
    expect(f.sent.at(-1)).toEqual({ method: "Page.screencastFrameAck", params: { sessionId: 7 } });
    const late: string[] = [];
    b.subscribe(1, (e) => e.type === "frame" && late.push(e.data));
    expect(late).toEqual(["AAAA"]);
    await b.closeAll();
  });

  test("リダイレクトなどで内側へ行ったら、白紙へ戻す", async () => {
    const f = fakeLauncher();
    let calls = 0;
    const b = new BrowserSessions(f.launch, { resolve: async () => (++calls === 1 ? ["93.184.216.34"] : ["10.0.0.9"]) });
    await b.open(1, "https://example.com/");
    f.emit("Page.frameNavigated", { frame: { url: "https://sneaky.example.com/" } });
    await flush();
    expect(f.sent.at(-1)).toEqual({ method: "Page.navigate", params: { url: "about:blank" } });
    expect(b.get(1)?.url).toBe("about:blank");
    await b.closeAll();
  });

  test("題は読み込みが終わったときに取る", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://example.com/");
    f.emit("Page.loadEventFired");
    await flush();
    expect(b.get(1)?.title).toBe("ページの題");
    await b.closeAll();
  });

  test("操作: タップ・スクロール・キー・文字を、範囲内に収めて渡す。知らないキーは断る", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://example.com/");
    await b.input(1, { kind: "click", x: 99999, y: -5 });
    const mouse = f.sent.filter((s) => s.method === "Input.dispatchMouseEvent");
    expect(mouse.map((m) => m.params.type)).toEqual(["mousePressed", "mouseReleased"]);
    expect(mouse[0].params).toMatchObject({ x: 540, y: 0 });
    await b.input(1, { kind: "scroll", x: 1, y: 1, dy: 99999 });
    expect(f.sent.at(-1)?.params).toMatchObject({ type: "mouseWheel", deltaY: 2000 });
    await b.input(1, { kind: "key", key: "Enter" });
    expect(f.sent.at(-2)?.params).toMatchObject({ type: "keyDown", key: "Enter", text: "\r" });
    await b.input(1, { kind: "text", text: "こんにちは" });
    expect(f.sent.at(-1)).toEqual({ method: "Input.insertText", params: { text: "こんにちは" } });
    await expect(b.input(1, { kind: "key", key: "F12" })).rejects.toThrow("キー");
    await expect(b.input(2, { kind: "key", key: "Enter" })).rejects.toThrow("開いていない");
    await b.closeAll();
  });

  test("閉じる: 窓口へ止める依頼を出し、見ている人に知らせる。落ちたときも同じ。期限が来たら閉じる", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC, ttlMs: 30 });
    await b.open(1, "https://example.com/");
    const ev: string[] = [];
    b.subscribe(1, (e) => ev.push(e.type === "closed" ? `closed:${e.reason}` : e.type));
    await new Promise((r) => setTimeout(r, 80));
    expect(b.get(1)).toBeNull();
    expect(ev).toContain("closed:30分たったので閉じた");
    expect(f.stops()).toBe(1);
    const g = fakeLauncher();
    const c = new BrowserSessions(g.launch, { resolve: PUBLIC });
    await c.open(2, "https://example.com/");
    g.crash();
    await flush();
    expect(c.get(2)).toBeNull();
    expect(g.stops()).toBe(1);
  });
});

describe("窓口コマンド", () => {
  test("起動に失敗したら、理由つきで断る", async () => {
    const l = commandLauncher(["x"], async () => ({ code: 1, out: "", err: "Chromium が見つからない" }));
    await expect(l()).rejects.toThrow("Chromium が見つからない");
    const bad = commandLauncher(["x"], async () => ({ code: 0, out: "not json", err: "" }));
    await expect(bad()).rejects.toThrow("読めない");
  });
});

describe("画面側の計算", () => {
  test("タップの位置をブラウザの座標へ直す。範囲外は無視", () => {
    const rect = { left: 10, top: 20, width: 270, height: 450 };
    expect(toViewPoint(10 + 135, 20 + 225, rect)).toEqual({ x: 270, y: 450 });
    expect(toViewPoint(0, 0, rect)).toBeNull();
    // 枠が横に広いと、画像は中央に収まり、左右の余白のタップは無視する
    const wide = { left: 0, top: 0, width: 1000, height: 450 };
    expect(toViewPoint(500, 225, wide)).toEqual({ x: 270, y: 450 });
    expect(toViewPoint(100, 225, wide)).toBeNull();
    expect(toViewPoint(500 - 135, 0, wide)).toEqual({ x: 0, y: 0 });
    expect(toViewPoint(5, 5, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });
  test("残り時間", () => {
    expect(remaining(1_000_000 + 125_000, 1_000_000)).toBe("2:05");
    expect(remaining(1, 1_000_000)).toBe("0:00");
  });
});

// ---- 窓口（MCP と画面用ルート）
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ME = { "Tailscale-User-Login": "owner@example.com" };
const PHONE = { "X-Forwarded-For": "100.64.0.9" };
const VPS = { "X-Forwarded-For": "100.64.0.1" };

function setup() {
  const config = { ...base, devNoAuth: false, allowedLogins: ["owner@example.com"], tailscaleSelfIps: ["100.64.0.1"] };
  const store = new Store(":memory:");
  new AgentTokenStore(store.db);
  store.db.query("INSERT INTO agent_tokens (name, hash, created_at) VALUES (?, ?, ?)").run("aki", sha("tok-aki"), Date.now());
  const memos = new MemoStore(store.db);
  const tasks = new TaskStore(store.db, "TASK");
  const f = fakeLauncher();
  const browser = new BrowserSessions(f.launch, { resolve: PUBLIC });
  const ops = new AgentOps(memos, tasks, () => {}, null, null, null, null, browser);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, browser, agentRun: (op, a, w) => ops.run(op, a, w) });
  const req = (path: string, init: RequestInit = {}, headers: Record<string, string> = { ...PHONE, ...ME }) =>
    app.request(path, { ...init, headers: { "Content-Type": "application/json", ...headers, ...(init.headers as object) } }, tailscaleEnv());
  const mcp = async (name: string, args: unknown) => {
    const r = await app.request("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), headers: { "Content-Type": "application/json", Authorization: "Bearer tok-aki" } });
    return (await r.json()) as { result?: { content: { text: string }[]; isError: boolean } };
  };
  const task = tasks.upsert({ source: "app", key: "b1", title: "ヘッドホンを探す", body: "" }, "hermes/default").task;
  return { req, mcp, task, browser, f, tasks };
}

describe("ブラウザカードの窓口", () => {
  test("エージェント（MCP）は、開く・閉じるまで。開くとタスクに記録が残る", async () => {
    const { mcp, task, browser, tasks } = setup();
    const r = await mcp("browser_open", { id: task.id, url: "https://example.com/" });
    expect(r.result?.isError).toBe(false);
    expect(JSON.parse(r.result!.content[0].text)).toMatchObject({ id: task.id, url: "https://example.com/" });
    expect(browser.get(task.id)).not.toBeNull();
    expect(tasks.events(task.id).some((e) => e.text.includes("ブラウザを開いた: https://example.com/"))).toBe(true);
    const c = await mcp("browser_close", { id: task.id });
    expect(c.result?.isError).toBe(false);
    expect(browser.get(task.id)).toBeNull();
  });

  test("エージェントが内側の URL を開こうとしたら断る", async () => {
    const { mcp, task, f } = setup();
    const r = await mcp("browser_open", { id: task.id, url: "http://169.254.169.254/latest/meta-data" });
    expect(r.result?.isError).toBe(true);
    expect(f.launches()).toBe(0);
  });

  test("画面用ルート: 状態・操作・移動・閉じる。VPS の中（エージェント）からは 403", async () => {
    const { req, mcp, task, f, browser } = setup();
    const url = (p = "") => `/api/apptasks/${task.id}/browser${p}`;
    expect(await (await req(url())).json()).toMatchObject({ enabled: true, session: null });
    await mcp("browser_open", { id: task.id, url: "https://example.com/" });
    expect(((await (await req(url())).json()) as { session: { url: string } }).session.url).toBe("https://example.com/");

    const post = (p: string, body: unknown, h?: Record<string, string>) => req(url(p), { method: "POST", body: JSON.stringify(body) }, h);
    expect((await post("/input", { kind: "click", x: 10, y: 20 })).status).toBe(200);
    expect((await post("/input", { kind: "key", key: "F12" })).status).toBe(400);
    expect((await post("/navigate", { url: "http://127.0.0.1/" })).status).toBe(400);
    expect((await post("/navigate", { url: "https://example.org/" })).status).toBe(200);
    expect(f.sent.at(-1)).toEqual({ method: "Page.navigate", params: { url: "https://example.org/" } });

    for (const [m, p] of [["POST", "/input"], ["POST", "/navigate"], ["DELETE", ""], ["GET", ""], ["GET", "/stream"]] as const) {
      expect((await req(url(p), { method: m, ...(m === "POST" ? { body: "{}" } : {}) }, { ...VPS, ...ME })).status).toBe(403);
    }
    expect(browser.get(task.id)).not.toBeNull();

    expect((await req(url(), { method: "DELETE" })).status).toBe(200);
    expect(browser.get(task.id)).toBeNull();
    expect((await req(`/api/apptasks/9999/browser`)).status).toBe(404);
    expect((await req(url("/stream"))).status).toBe(404);
  });

  test("サーバーに窓口が設定されていないときは、使えないと答える", async () => {
    const config = { ...base, devNoAuth: false, allowedLogins: ["owner@example.com"], tailscaleSelfIps: ["100.64.0.1"] };
    const store = new Store(":memory:");
    const tasks = new TaskStore(store.db, "TASK");
    const t = tasks.upsert({ source: "app", key: "x", title: "x", body: "" }, "a").task;
    const app = createApp(config, new Hub(config, store, null), store, ".", { tasks });
    const r = await app.request(`/api/apptasks/${t.id}/browser`, { headers: { ...PHONE, ...ME } }, tailscaleEnv());
    expect(await r.json()).toMatchObject({ enabled: false, session: null });
  });
});

describe("複数タブ", () => {
  /** タブごとに別の偽の DevTools を返す偽ブラウザ */
  function multi() {
    const logs: { tab: number; method: string; params: Record<string, unknown> }[] = [];
    const handlers = new Map<number, (m: string, p: Record<string, unknown>) => void>();
    const closers = new Map<number, () => void>();
    const closedTabs: number[] = [];
    let n = 0;
    const mk = (): CdpLike => {
      const id = ++n;
      return {
        async send(method, params = {}) {
          logs.push({ tab: id, method, params });
          if (method === "Page.getNavigationHistory") return { currentIndex: 1, entries: [{ id: 10 }, { id: 11 }] };
          return {};
        },
        on: (fn) => handlers.set(id, fn),
        onClose: (fn) => closers.set(id, fn),
        close: () => {},
      };
    };
    const launch = async () => ({
      cdp: mk(),
      stop: async () => {},
      newTab: async () => {
        const cdp = mk();
        const tabNo = n;
        return { cdp, close: async () => void closedTabs.push(tabNo) };
      },
    });
    return { launch, logs, emit: (tab: number, m: string, p: Record<string, unknown> = {}) => handlers.get(tab)?.(m, p), crash: (tab: number) => closers.get(tab)?.(), closedTabs };
  }

  test("タブを足して替える。流れは見ているタブだけ。上限は5", async () => {
    const f = multi();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://a.example/");
    const frames: string[] = [];
    const states: { active: number; tabs: number }[] = [];
    b.subscribe(1, (e) => (e.type === "frame" ? frames.push(e.data) : e.type === "state" && states.push({ active: e.info.active, tabs: e.info.tabs.length })));
    f.emit(1, "Page.screencastFrame", { data: "A1", sessionId: 1 });
    const i = await b.newTab(1, "https://b.example/");
    expect(i.tabs.map((t) => t.id)).toEqual([1, 2]);
    expect(i.active).toBe(2);
    expect(f.logs.some((l) => l.tab === 1 && l.method === "Page.stopScreencast")).toBe(true);
    expect(f.logs.some((l) => l.tab === 2 && l.method === "Page.startScreencast")).toBe(true);
    expect(f.logs.some((l) => l.tab === 2 && l.method === "Page.navigate" && l.params.url === "https://b.example/")).toBe(true);
    f.emit(1, "Page.screencastFrame", { data: "A2", sessionId: 2 }); // 見ていないタブの画面は流さない
    f.emit(2, "Page.screencastFrame", { data: "B1", sessionId: 1 });
    expect(frames).toEqual(["A1", "B1"]);
    // 見ているタブへの操作は、そのタブへ
    await b.input(1, { kind: "click", x: 5, y: 5 });
    expect(f.logs.filter((l) => l.method === "Input.dispatchMouseEvent").every((l) => l.tab === 2)).toBe(true);
    // 替える → そのタブの直近の画面がすぐ出る
    await b.activate(1, 1);
    expect(frames.at(-1)).toBe("A2");
    for (let k = 0; k < 3; k++) await b.newTab(1);
    expect(b.get(1)!.tabs.length).toBe(5);
    await expect(b.newTab(1)).rejects.toThrow("5 つまで");
    await expect(b.activate(1, 99)).rejects.toBeInstanceOf(BrowserError);
  });

  test("新しいタブの URL も内側へは行かせない", async () => {
    const f = multi();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://a.example/");
    await expect(b.newTab(1, "http://169.254.169.254/")).rejects.toThrow("内側");
    expect(b.get(1)!.tabs.length).toBe(1);
  });

  test("タブを閉じる: 見ていたタブなら隣へ。最後の1つを閉じれば全体が閉じる。落ちたタブも片づく", async () => {
    const f = multi();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://a.example/");
    await b.newTab(1, "https://b.example/");
    await b.newTab(1, "https://c.example/");
    expect(b.get(1)!.active).toBe(3);
    await b.closeTab(1, 3);
    expect(f.closedTabs).toEqual([3]);
    expect(b.get(1)!.active).toBe(2);
    f.crash(2); // 2 が落ちた
    await flush();
    expect(b.get(1)!.tabs.map((t) => t.id)).toEqual([1]);
    expect(b.get(1)!.active).toBe(1);
    const reasons: string[] = [];
    b.subscribe(1, (e) => e.type === "closed" && reasons.push(e.reason));
    await b.closeTab(1, 1);
    expect(b.get(1)).toBeNull();
    expect(reasons.length).toBe(1);
  });

  test("戻る・進む・読み直し", async () => {
    const f = multi();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://a.example/");
    await b.input(1, { kind: "back" });
    expect(f.logs.find((l) => l.method === "Page.navigateToHistoryEntry")!.params.entryId).toBe(10);
    await expect(b.input(1, { kind: "forward" })).rejects.toThrow("進めるページが無い");
    await b.input(1, { kind: "reload" });
    expect(f.logs.some((l) => l.method === "Page.reload")).toBe(true);
  });

  test("複数タブに対応しないブラウザでは、足せない", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://a.example/");
    await expect(b.newTab(1)).rejects.toThrow("複数のタブ");
  });
});

describe("カードの大きさに合わせる", () => {
  test("画面の大きさを全タブに伝え、見ているタブの流れを張り直す。範囲に収め、ほぼ同じなら何もしない", async () => {
    const f = fakeLauncher();
    const b = new BrowserSessions(f.launch, { resolve: PUBLIC });
    await b.open(1, "https://a.example/");
    const n0 = f.sent.length;
    expect((await b.resize(1, 600, 500)).width).toBe(600);
    const metrics = f.sent.slice(n0).find((x) => x.method === "Emulation.setDeviceMetricsOverride")!;
    expect(metrics.params).toMatchObject({ width: 600, height: 500, mobile: true });
    expect(f.sent.slice(n0).some((x) => x.method === "Page.startScreencast" && x.params.maxWidth === 600 && x.params.maxHeight === 500)).toBe(true);
    const n1 = f.sent.length;
    await b.resize(1, 604, 508);
    expect(f.sent.length).toBe(n1);
    const big = await b.resize(1, 99999, 10);
    expect(big).toMatchObject({ width: 1280, height: 240 });
    expect(f.sent.at(-1)!.method).toBe("Page.startScreencast");
    expect(f.sent.some((x) => x.method === "Emulation.setDeviceMetricsOverride" && x.params.width === 1280 && x.params.mobile === false)).toBe(true);
    // タップの範囲は新しい大きさで切る
    await b.input(1, { kind: "click", x: 5000, y: 5000 });
    const press = f.sent.filter((x) => x.method === "Input.dispatchMouseEvent").at(-2)!;
    expect(press.params).toMatchObject({ x: 1280, y: 240 });
    await expect(b.resize(9, 600, 500)).rejects.toBeInstanceOf(BrowserError);
  });

  test("タップの位置を、画面の大きさで直す", () => {
    const frame = { left: 0, top: 0, width: 400, height: 200 };
    expect(toViewPoint(200, 100, frame, { width: 800, height: 400 })).toEqual({ x: 400, y: 200 });
    expect(containedRect({ left: 0, top: 0, width: 400, height: 400 }, { width: 800, height: 400 })).toEqual({ left: 0, top: 100, width: 400, height: 200 });
  });
});
