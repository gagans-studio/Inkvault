// ブラウザカード: エージェントが開いたブラウザを、タスクの画面にライブで映す。
// ブラウザ本体は別ユーザー（browserbroker）の使い捨てプロファイルで動く（deploy/browser/inkvault-browser）。
// ここは起動・DevTools（CDP）への接続・画面（JPEG）の中継・操作の受け渡しだけ。操作を決められるのは画面（オーナー）だけ。
// 守り: http / https のみ・内側のアドレス（自分・社内・Tailscale・リンクローカル）へは行かせない（移動のたびに調べ直す）・ダウンロード不可・30分で閉じる・Cookie は閉じると消える。
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class BrowserError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message);
  }
}

/** 見せる画面の大きさ（スマホの縦長） */
export const VIEW = { width: 540, height: 900 };
/** 画面の大きさの範囲（カードの大きさに合わせて変える） */
export const VIEW_MIN = { width: 320, height: 240 };
export const VIEW_MAX = { width: 1280, height: 1600 };
export const DEFAULT_TTL_MS = 30 * 60_000;

function ipv4Blocked(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // Tailscale・CGNAT
    (a === 169 && b === 254) || // リンクローカル・クラウドのメタデータ
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** 行かせてはいけない IP か（IPv4・IPv6・IPv4 写し） */
export function isBlockedIp(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(v) === 4) return ipv4Blocked(v);
  if (isIP(v) !== 6) return true;
  const mapped = /^(?:0{0,4}:){0,5}(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(v) ?? /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return ipv4Blocked(mapped[1]);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v);
  if (hex) {
    const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16);
    return ipv4Blocked(`${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`);
  }
  return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith("ff") || v.startsWith("64:ff9b") || v.startsWith("2002:");
}

type Resolve = (host: string) => Promise<string[]>;
const dnsResolve: Resolve = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** 開いてよい URL か調べて、正規化した URL を返す。だめなら BrowserError(400) */
export async function checkUrl(raw: string, resolve: Resolve = dnsResolve): Promise<string> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new BrowserError("URL の形が違う", 400);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new BrowserError("開けるのは http / https だけ", 400);
  if (u.username || u.password) throw new BrowserError("ID・パスワード入りの URL は開けない", 400);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) throw new BrowserError("URL の形が違う", 400);
  if (host === "localhost" || /\.(localhost|local|internal|lan|home|corp|ts\.net)$/.test(host) || (!host.includes(".") && isIP(host) === 0)) {
    throw new BrowserError("内側のアドレスは開けない", 400);
  }
  let addrs: string[];
  if (isIP(host)) addrs = [host];
  else {
    try {
      addrs = await resolve(host);
    } catch {
      throw new BrowserError("そのアドレスが見つからない", 400);
    }
  }
  if (!addrs.length || addrs.some(isBlockedIp)) throw new BrowserError("内側のアドレスは開けない", 400);
  return u.href;
}

// ---- DevTools（CDP）
type Pending = { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void };
export interface CdpLike {
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  on(fn: (method: string, params: Record<string, unknown>) => void): void;
  onClose(fn: () => void): void;
  close(): void;
}

export class Cdp implements CdpLike {
  private id = 0;
  private pending = new Map<number, Pending>();
  private listeners: ((m: string, p: Record<string, unknown>) => void)[] = [];
  private closers: (() => void)[] = [];
  private constructor(private ws: WebSocket) {
    ws.onmessage = (ev) => {
      let m: { id?: number; result?: Record<string, unknown>; error?: { message?: string }; method?: string; params?: Record<string, unknown> };
      try {
        m = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (m.id !== undefined) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (p) m.error ? p.reject(new Error(m.error.message ?? "CDP error")) : p.resolve(m.result ?? {});
      } else if (m.method) for (const l of this.listeners) l(m.method, m.params ?? {});
    };
    ws.onclose = () => {
      for (const p of this.pending.values()) p.reject(new Error("ブラウザとの接続が切れた"));
      this.pending.clear();
      for (const c of this.closers) c();
    };
  }
  static connect(url: string): Promise<Cdp> {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      const t = setTimeout(() => {
        ws.close();
        rej(new Error("ブラウザにつながらない"));
      }, 8000);
      ws.onopen = () => {
        clearTimeout(t);
        res(new Cdp(ws));
      };
      ws.onerror = () => {
        clearTimeout(t);
        rej(new Error("ブラウザにつながらない"));
      };
    });
  }
  send(method: string, params: Record<string, unknown> = {}) {
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }
  on(fn: (m: string, p: Record<string, unknown>) => void) {
    this.listeners.push(fn);
  }
  onClose(fn: () => void) {
    this.closers.push(fn);
  }
  close() {
    try {
      this.ws.close();
    } catch {
      // 閉じていれば何もしない
    }
  }
}

// ---- セッション
export type BrowserEvent = { type: "frame"; data: string } | { type: "state"; info: BrowserInfo } | { type: "closed"; reason: string };
export interface TabInfo {
  id: number;
  url: string;
  title: string;
}
export interface BrowserInfo {
  taskId: number;
  /** いま見ているタブの URL・題 */
  url: string;
  title: string;
  startedAt: number;
  expiresAt: number;
  width: number;
  height: number;
  tabs: TabInfo[];
  /** いま見ているタブの id */
  active: number;
}
export type BrowserInput =
  | { kind: "click"; x: number; y: number }
  | { kind: "scroll"; x: number; y: number; dy: number }
  | { kind: "key"; key: string }
  | { kind: "text"; text: string }
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "reload" };

/** 1つのタスクで開けるタブの数 */
export const MAX_TABS = 5;

const KEYS: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: "Enter", vk: 13, text: "\r" },
  Backspace: { code: "Backspace", vk: 8 },
  Tab: { code: "Tab", vk: 9 },
  Escape: { code: "Escape", vk: 27 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  PageDown: { code: "PageDown", vk: 34 },
  PageUp: { code: "PageUp", vk: 33 },
};

export interface LaunchedTab {
  cdp: CdpLike;
  close: () => Promise<void>;
}
export interface Launched {
  cdp: CdpLike;
  stop: () => Promise<void>;
  /** 同じブラウザに、新しいタブを足す（無ければ複数タブは使えない） */
  newTab?: () => Promise<LaunchedTab>;
}
export type Launcher = () => Promise<Launched>;

type Run = (args: string[]) => Promise<{ code: number; out: string; err: string }>;
async function spawnRun(cmd: string[], args: string[]) {
  const p = Bun.spawn([...cmd, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), 30_000);
  try {
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out, err };
  } finally {
    clearTimeout(timer);
  }
}

type Target = { id?: string; type: string; webSocketDebuggerUrl?: string };

/** 窓口コマンド（start / stop）でブラウザを起動し、最初のタブの DevTools につなぐ */
export function commandLauncher(cmd: string[], run: Run = (a) => spawnRun(cmd, a)): Launcher {
  return async () => {
    const r = await run(["start"]);
    if (r.code !== 0) throw new BrowserError(`ブラウザを起動できない: ${(r.err || r.out).trim().slice(-300)}`);
    let info: { port: number; pid: number };
    try {
      info = JSON.parse(r.out);
    } catch {
      throw new BrowserError("ブラウザの起動の返事が読めない");
    }
    const base = `http://127.0.0.1:${info.port}`;
    const stop = async () => void (await run(["stop", String(info.pid)]).catch(() => null));
    try {
      let wsUrl = "";
      for (let i = 0; i < 40 && !wsUrl; i++) {
        try {
          const list = (await (await fetch(`${base}/json/list`)).json()) as Target[];
          wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? "";
        } catch {
          // 起動待ち
        }
        if (!wsUrl) await Bun.sleep(250);
      }
      if (!wsUrl) throw new BrowserError("ブラウザのタブが見つからない");
      const newTab = async (): Promise<LaunchedTab> => {
        const res = await fetch(`${base}/json/new?about:blank`, { method: "PUT" });
        const t = (await res.json().catch(() => null)) as Target | null;
        if (!res.ok || !t?.id || !t.webSocketDebuggerUrl) throw new BrowserError("新しいタブを開けない");
        const id = t.id;
        let cdp: Cdp;
        try {
          cdp = await Cdp.connect(t.webSocketDebuggerUrl);
        } catch (e) {
          await fetch(`${base}/json/close/${id}`).catch(() => null);
          throw new BrowserError(e instanceof Error ? e.message : String(e));
        }
        return { cdp, close: async () => void (await fetch(`${base}/json/close/${id}`).catch(() => null)) };
      };
      return { cdp: await Cdp.connect(wsUrl), stop, newTab };
    } catch (e) {
      await stop();
      throw e instanceof BrowserError ? e : new BrowserError(e instanceof Error ? e.message : String(e));
    }
  };
}

interface Tab {
  id: number;
  cdp: CdpLike;
  close: () => Promise<void>;
  url: string;
  title: string;
  last: string;
  closing: boolean;
}

interface Session {
  taskId: number;
  startedAt: number;
  expiresAt: number;
  tabs: Map<number, Tab>;
  view: { width: number; height: number };
  active: number;
  nextTab: number;
  launched: Launched;
  listeners: Set<(e: BrowserEvent) => void>;
  timer: ReturnType<typeof setTimeout>;
  closing: boolean;
}

const infoOf = (s: Session): BrowserInfo => {
  const a = s.tabs.get(s.active);
  return {
    taskId: s.taskId,
    url: a?.url ?? "about:blank",
    title: a?.title ?? "",
    startedAt: s.startedAt,
    expiresAt: s.expiresAt,
    ...s.view,
    tabs: [...s.tabs.values()].map((t) => ({ id: t.id, url: t.url, title: t.title })),
    active: s.active,
  };
};

export class BrowserSessions {
  private s = new Map<number, Session>();
  constructor(
    private launch: Launcher,
    private opts: { ttlMs?: number; max?: number; resolve?: Resolve } = {},
  ) {}

  get(taskId: number): BrowserInfo | null {
    const s = this.s.get(taskId);
    return s ? infoOf(s) : null;
  }
  count() {
    return this.s.size;
  }

  /** 開く。すでに開いていれば、いま見ているタブがその URL へ移る */
  async open(taskId: number, rawUrl: string): Promise<BrowserInfo> {
    const url = await checkUrl(rawUrl, this.opts.resolve);
    const have = this.s.get(taskId);
    if (have) {
      await this.navigate(taskId, url);
      return infoOf(have);
    }
    if (this.s.size >= (this.opts.max ?? 2)) throw new BrowserError("ブラウザを同時に開ける数の上限（先に閉じてください）", 409);
    const launched = await this.launch();
    const ttl = this.opts.ttlMs ?? DEFAULT_TTL_MS;
    const now = Date.now();
    const s: Session = {
      taskId,
      startedAt: now,
      expiresAt: now + ttl,
      tabs: new Map(),
      view: { ...VIEW },
      active: 1,
      nextTab: 1,
      launched,
      listeners: new Set(),
      timer: setTimeout(() => void this.close(taskId, "30分たったので閉じた"), ttl),
      closing: false,
    };
    this.s.set(taskId, s);
    try {
      await this.addTab(s, { cdp: launched.cdp, close: async () => launched.cdp.close() }, url);
    } catch (e) {
      await this.close(taskId, "開けなかった");
      throw e instanceof BrowserError ? e : new BrowserError(e instanceof Error ? e.message : String(e));
    }
    return infoOf(s);
  }

  private emit(s: Session, e: BrowserEvent) {
    for (const l of s.listeners) {
      try {
        l(e);
      } catch {
        // 1人の失敗で他を止めない
      }
    }
  }
  private emitState(s: Session) {
    this.emit(s, { type: "state", info: infoOf(s) });
  }

  /** タブを準備して、URL を開く。最初のタブなら、そのまま見ているタブにする */
  private async addTab(s: Session, lt: LaunchedTab, url: string): Promise<Tab> {
    const tab: Tab = { id: s.nextTab++, cdp: lt.cdp, close: lt.close, url, title: "", last: "", closing: false };
    s.tabs.set(tab.id, tab);
    lt.cdp.onClose(() => void this.dropTab(s, tab.id, "ブラウザが終了した"));
    lt.cdp.on((method, p) => void this.onEvent(s, tab, method, p));
    const c = lt.cdp;
    await c.send("Page.enable");
    await c.send("Page.setDownloadBehavior", { behavior: "deny" }).catch(() => null);
    await c.send("Emulation.setDeviceMetricsOverride", { ...s.view, deviceScaleFactor: 1, mobile: s.view.width < 700 });
    const first = s.tabs.size === 1;
    if (first) {
      s.active = tab.id;
      await this.startCast(s, tab);
    }
    await c.send("Page.navigate", { url });
    return tab;
  }

  private async startCast(s: Session, tab: Tab) {
    await tab.cdp.send("Page.startScreencast", { format: "jpeg", quality: 55, maxWidth: s.view.width, maxHeight: s.view.height, everyNthFrame: 1 });
  }

  /** 画面の大きさを、カードの大きさに合わせる（全タブ）。範囲に収め、ほとんど変わらないときは何もしない */
  async resize(taskId: number, w: number, h: number): Promise<BrowserInfo> {
    const s = this.need(taskId);
    const clamp = (v: unknown, lo: number, hi: number, cur: number) => (Number.isFinite(Number(v)) ? Math.round(Math.min(hi, Math.max(lo, Number(v)))) : cur);
    const width = clamp(w, VIEW_MIN.width, VIEW_MAX.width, s.view.width);
    const height = clamp(h, VIEW_MIN.height, VIEW_MAX.height, s.view.height);
    if (Math.abs(width - s.view.width) < 16 && Math.abs(height - s.view.height) < 16) return infoOf(s);
    s.view = { width, height };
    for (const t of s.tabs.values()) await t.cdp.send("Emulation.setDeviceMetricsOverride", { ...s.view, deviceScaleFactor: 1, mobile: width < 700 }).catch(() => null);
    const a = s.tabs.get(s.active);
    if (a) {
      await a.cdp.send("Page.stopScreencast").catch(() => null);
      await this.startCast(s, a).catch(() => null);
    }
    this.emitState(s);
    return infoOf(s);
  }

  /** 新しいタブを開いて、そこへ移る */
  async newTab(taskId: number, rawUrl = ""): Promise<BrowserInfo> {
    const s = this.need(taskId);
    const url = rawUrl.trim() ? await checkUrl(rawUrl, this.opts.resolve) : "about:blank";
    if (s.tabs.size >= MAX_TABS) throw new BrowserError(`タブは ${MAX_TABS} つまで（どれか閉じてください）`, 409);
    if (!s.launched.newTab) throw new BrowserError("このブラウザでは、複数のタブは使えない", 501);
    const lt = await s.launched.newTab();
    let tab: Tab;
    try {
      tab = await this.addTab(s, lt, url);
    } catch (e) {
      await lt.close().catch(() => null);
      throw e instanceof BrowserError ? e : new BrowserError(e instanceof Error ? e.message : String(e));
    }
    await this.activate(taskId, tab.id);
    return infoOf(s);
  }

  /** 見るタブを替える。替えたタブだけ画面を流す */
  async activate(taskId: number, tabId: number): Promise<BrowserInfo> {
    const s = this.need(taskId);
    const next = s.tabs.get(tabId);
    if (!next) throw new BrowserError("そのタブは無い", 404);
    const prev = s.tabs.get(s.active);
    if (prev && prev !== next) await prev.cdp.send("Page.stopScreencast").catch(() => null);
    s.active = tabId;
    await next.cdp.send("Page.bringToFront").catch(() => null);
    await this.startCast(s, next).catch(() => null);
    this.emitState(s);
    if (next.last) this.emit(s, { type: "frame", data: next.last });
    return infoOf(s);
  }

  async closeTab(taskId: number, tabId: number) {
    const s = this.need(taskId);
    if (!s.tabs.has(tabId)) throw new BrowserError("そのタブは無い", 404);
    await this.dropTab(s, tabId, "最後のタブを閉じた");
  }

  /** タブを捨てる（閉じた・ブラウザが落ちた）。見ていたタブなら隣へ移り、最後の1つなら全体を閉じる */
  private async dropTab(s: Session, tabId: number, lastReason: string) {
    const tab = s.tabs.get(tabId);
    if (!tab || tab.closing || s.closing) return;
    tab.closing = true;
    const order = [...s.tabs.keys()];
    s.tabs.delete(tabId);
    if (!s.tabs.size) {
      await this.close(s.taskId, lastReason);
      return;
    }
    if (s.active === tabId) {
      const i = order.indexOf(tabId);
      const nextId = order[i + 1] ?? order[i - 1];
      tab.cdp.close();
      await tab.close().catch(() => null);
      await this.activate(s.taskId, nextId).catch(() => null);
      return;
    }
    tab.cdp.close();
    await tab.close().catch(() => null);
    this.emitState(s);
  }

  private async onEvent(s: Session, tab: Tab, method: string, p: Record<string, unknown>) {
    if (method === "Page.screencastFrame") {
      tab.last = String(p.data ?? "");
      void tab.cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => null);
      if (tab.id === s.active) this.emit(s, { type: "frame", data: tab.last });
    } else if (method === "Page.frameNavigated") {
      const f = p.frame as { parentId?: string; url?: string } | undefined;
      if (!f || f.parentId || !f.url || f.url === "about:blank") return;
      try {
        tab.url = await checkUrl(f.url, this.opts.resolve);
      } catch {
        // 内側へ行こうとした（リダイレクトなど）。白紙へ戻す
        tab.url = "about:blank";
        await tab.cdp.send("Page.navigate", { url: "about:blank" }).catch(() => null);
      }
      this.emitState(s);
    } else if (method === "Page.loadEventFired") {
      const r = await tab.cdp.send("Runtime.evaluate", { expression: "document.title", returnByValue: true }).catch(() => null);
      const t = (r?.result as { value?: unknown } | undefined)?.value;
      if (typeof t === "string") {
        tab.title = t.slice(0, 200);
        this.emitState(s);
      }
    }
  }

  /** 画面を見はじめる。直近の1枚をすぐ渡す。最初の1人が来たら、見ているタブの流れを始める */
  subscribe(taskId: number, fn: (e: BrowserEvent) => void): (() => void) | null {
    const s = this.s.get(taskId);
    if (!s) return null;
    s.listeners.add(fn);
    fn({ type: "state", info: infoOf(s) });
    const a = s.tabs.get(s.active);
    if (a?.last) fn({ type: "frame", data: a.last });
    return () => void s.listeners.delete(fn);
  }

  private need(taskId: number): Session {
    const s = this.s.get(taskId);
    if (!s) throw new BrowserError("ブラウザは開いていない", 404);
    return s;
  }
  private activeTab(taskId: number): Tab {
    const s = this.need(taskId);
    const t = s.tabs.get(s.active);
    if (!t) throw new BrowserError("ブラウザは開いていない", 404);
    return t;
  }

  async navigate(taskId: number, rawUrl: string) {
    const t = this.activeTab(taskId);
    const url = await checkUrl(rawUrl, this.opts.resolve);
    await t.cdp.send("Page.navigate", { url });
  }

  async input(taskId: number, i: BrowserInput) {
    const t = this.activeTab(taskId);
    const send = t.cdp.send.bind(t.cdp);
    const s = this.need(taskId);
    const num = (v: unknown, max: number) => Math.min(max, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0));
    if (i.kind === "click") {
      const x = num(i.x, s.view.width);
      const y = num(i.y, s.view.height);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    } else if (i.kind === "scroll") {
      const dy = Math.min(2000, Math.max(-2000, Number.isFinite(Number(i.dy)) ? Number(i.dy) : 0));
      await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: num(i.x, s.view.width), y: num(i.y, s.view.height), deltaX: 0, deltaY: dy });
    } else if (i.kind === "key") {
      const k = KEYS[i.key];
      if (!k) throw new BrowserError("使えないキー", 400);
      const base = { key: i.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
      await send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...base, ...(k.text ? { text: k.text } : {}) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    } else if (i.kind === "text") {
      const text = String(i.text ?? "").slice(0, 2000);
      if (text) await send("Input.insertText", { text });
    } else if (i.kind === "back" || i.kind === "forward") {
      const h = (await send("Page.getNavigationHistory")) as { currentIndex?: number; entries?: { id: number }[] };
      const e = h.entries?.[(h.currentIndex ?? 0) + (i.kind === "back" ? -1 : 1)];
      if (!e) throw new BrowserError(i.kind === "back" ? "戻れるページが無い" : "進めるページが無い", 409);
      await send("Page.navigateToHistoryEntry", { entryId: e.id });
    } else if (i.kind === "reload") {
      await send("Page.reload");
    } else throw new BrowserError("操作の種類が違う", 400);
  }

  async close(taskId: number, reason = "閉じた") {
    const s = this.s.get(taskId);
    if (!s || s.closing) return;
    s.closing = true;
    this.s.delete(taskId);
    clearTimeout(s.timer);
    this.emit(s, { type: "closed", reason });
    for (const t of s.tabs.values()) t.cdp.close();
    await s.launched.stop().catch(() => null);
  }

  async closeAll() {
    await Promise.all([...this.s.keys()].map((id) => this.close(id, "サーバーを止めた")));
  }
}
