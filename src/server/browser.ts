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
export interface BrowserInfo {
  taskId: number;
  url: string;
  title: string;
  startedAt: number;
  expiresAt: number;
  width: number;
  height: number;
}
export type BrowserInput =
  | { kind: "click"; x: number; y: number }
  | { kind: "scroll"; x: number; y: number; dy: number }
  | { kind: "key"; key: string }
  | { kind: "text"; text: string };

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

export interface Launched {
  cdp: CdpLike;
  stop: () => Promise<void>;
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
    const stop = async () => void (await run(["stop", String(info.pid)]).catch(() => null));
    try {
      let wsUrl = "";
      for (let i = 0; i < 40 && !wsUrl; i++) {
        try {
          const list = (await (await fetch(`http://127.0.0.1:${info.port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl?: string }[];
          wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? "";
        } catch {
          // 起動待ち
        }
        if (!wsUrl) await Bun.sleep(250);
      }
      if (!wsUrl) throw new BrowserError("ブラウザのタブが見つからない");
      return { cdp: await Cdp.connect(wsUrl), stop };
    } catch (e) {
      await stop();
      throw e instanceof BrowserError ? e : new BrowserError(e instanceof Error ? e.message : String(e));
    }
  };
}

interface Session {
  info: BrowserInfo;
  cdp: CdpLike;
  stop: () => Promise<void>;
  listeners: Set<(e: BrowserEvent) => void>;
  last: string;
  timer: ReturnType<typeof setTimeout>;
  closing: boolean;
}

export class BrowserSessions {
  private s = new Map<number, Session>();
  constructor(
    private launch: Launcher,
    private opts: { ttlMs?: number; max?: number; resolve?: Resolve } = {},
  ) {}

  get(taskId: number): BrowserInfo | null {
    return this.s.get(taskId)?.info ?? null;
  }
  count() {
    return this.s.size;
  }

  /** 開く。すでに開いていれば、その URL へ移る */
  async open(taskId: number, rawUrl: string): Promise<BrowserInfo> {
    const url = await checkUrl(rawUrl, this.opts.resolve);
    const have = this.s.get(taskId);
    if (have) {
      await this.navigate(taskId, url);
      return have.info;
    }
    if (this.s.size >= (this.opts.max ?? 2)) throw new BrowserError("ブラウザを同時に開ける数の上限（先に閉じてください）", 409);
    const { cdp, stop } = await this.launch();
    const ttl = this.opts.ttlMs ?? DEFAULT_TTL_MS;
    const now = Date.now();
    const s: Session = {
      info: { taskId, url, title: "", startedAt: now, expiresAt: now + ttl, ...VIEW },
      cdp,
      stop,
      listeners: new Set(),
      last: "",
      timer: setTimeout(() => void this.close(taskId, "30分たったので閉じた"), ttl),
      closing: false,
    };
    this.s.set(taskId, s);
    cdp.onClose(() => void this.close(taskId, "ブラウザが終了した"));
    cdp.on((method, p) => void this.onEvent(s, method, p));
    try {
      await cdp.send("Page.enable");
      await cdp.send("Page.setDownloadBehavior", { behavior: "deny" }).catch(() => null);
      await cdp.send("Emulation.setDeviceMetricsOverride", { ...VIEW, deviceScaleFactor: 1, mobile: true });
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 55, maxWidth: VIEW.width, maxHeight: VIEW.height, everyNthFrame: 1 });
      await cdp.send("Page.navigate", { url });
    } catch (e) {
      await this.close(taskId, "開けなかった");
      throw new BrowserError(e instanceof Error ? e.message : String(e));
    }
    return s.info;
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

  private async onEvent(s: Session, method: string, p: Record<string, unknown>) {
    if (method === "Page.screencastFrame") {
      s.last = String(p.data ?? "");
      void s.cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => null);
      this.emit(s, { type: "frame", data: s.last });
    } else if (method === "Page.frameNavigated") {
      const f = p.frame as { parentId?: string; url?: string } | undefined;
      if (!f || f.parentId || !f.url || f.url === "about:blank") return;
      try {
        s.info.url = await checkUrl(f.url, this.opts.resolve);
      } catch {
        // 内側へ行こうとした（リダイレクトなど）。白紙へ戻す
        s.info.url = "about:blank";
        await s.cdp.send("Page.navigate", { url: "about:blank" }).catch(() => null);
      }
      this.emit(s, { type: "state", info: { ...s.info } });
    } else if (method === "Page.loadEventFired") {
      const r = await s.cdp.send("Runtime.evaluate", { expression: "document.title", returnByValue: true }).catch(() => null);
      const t = (r?.result as { value?: unknown } | undefined)?.value;
      if (typeof t === "string") {
        s.info.title = t.slice(0, 200);
        this.emit(s, { type: "state", info: { ...s.info } });
      }
    }
  }

  /** 画面を見はじめる。直近の1枚をすぐ渡す */
  subscribe(taskId: number, fn: (e: BrowserEvent) => void): (() => void) | null {
    const s = this.s.get(taskId);
    if (!s) return null;
    s.listeners.add(fn);
    fn({ type: "state", info: { ...s.info } });
    if (s.last) fn({ type: "frame", data: s.last });
    return () => void s.listeners.delete(fn);
  }

  async navigate(taskId: number, rawUrl: string) {
    const s = this.s.get(taskId);
    if (!s) throw new BrowserError("ブラウザは開いていない", 404);
    const url = await checkUrl(rawUrl, this.opts.resolve);
    await s.cdp.send("Page.navigate", { url });
  }

  async input(taskId: number, i: BrowserInput) {
    const s = this.s.get(taskId);
    if (!s) throw new BrowserError("ブラウザは開いていない", 404);
    const num = (v: unknown, max: number) => Math.min(max, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0));
    if (i.kind === "click") {
      const x = num(i.x, VIEW.width);
      const y = num(i.y, VIEW.height);
      await s.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    } else if (i.kind === "scroll") {
      const dy = Math.min(2000, Math.max(-2000, Number.isFinite(Number(i.dy)) ? Number(i.dy) : 0));
      await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: num(i.x, VIEW.width), y: num(i.y, VIEW.height), deltaX: 0, deltaY: dy });
    } else if (i.kind === "key") {
      const k = KEYS[i.key];
      if (!k) throw new BrowserError("使えないキー", 400);
      const base = { key: i.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
      await s.cdp.send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...base, ...(k.text ? { text: k.text } : {}) });
      await s.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    } else if (i.kind === "text") {
      const t = String(i.text ?? "").slice(0, 2000);
      if (t) await s.cdp.send("Input.insertText", { text: t });
    } else throw new BrowserError("操作の種類が違う", 400);
  }

  async close(taskId: number, reason = "閉じた") {
    const s = this.s.get(taskId);
    if (!s || s.closing) return;
    s.closing = true;
    this.s.delete(taskId);
    clearTimeout(s.timer);
    this.emit(s, { type: "closed", reason });
    s.cdp.close();
    await s.stop().catch(() => null);
  }

  async closeAll() {
    await Promise.all([...this.s.keys()].map((id) => this.close(id, "サーバーを止めた")));
  }
}
