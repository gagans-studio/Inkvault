// ブラウザカード: エージェントが開いたブラウザを、ライブで見る。タップ・スクロール・入力もできる（ログインや CAPTCHA を任せる用）。
// 画面は SSE で流れてくる JPEG。操作を送れるのは、ここ（オーナーの画面）だけ。
import { useCallback, useEffect, useRef, useState } from "react";
import { containedRect, remaining, toViewPoint, VIEW } from "./browser-view";

interface TabInfo {
  id: number;
  url: string;
  title: string;
}
interface Info {
  tabs?: TabInfo[];
  active?: number;
  taskId: number;
  url: string;
  title: string;
  expiresAt: number;
  width: number;
  height: number;
}

/** 開いているかを数秒おきに見る（タブを出すかどうか） */
export function useBrowserOpen(taskId: number, off: boolean): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (off) return;
    let alive = true;
    const tick = () =>
      fetch(`/api/apptasks/${taskId}/browser`)
        .then((r) => (r.ok ? r.json() : null))
        .then((v: { session?: unknown } | null) => alive && setOpen(!!v?.session))
        .catch(() => null);
    void tick();
    const t = setInterval(tick, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [taskId, off]);
  return open;
}

/** 送る。失敗の理由（内側のアドレスは開けない、など）は文で返す。成功は null */
const post = async (taskId: number, path: string, body: unknown, method = "POST"): Promise<string | null> => {
  try {
    const r = await fetch(`/api/apptasks/${taskId}/browser/${path}`, { method, headers: { "Content-Type": "application/json" }, body: method === "DELETE" ? undefined : JSON.stringify(body) });
    if (r.ok) return null;
    return ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "操作できませんでした";
  } catch {
    return "つながりませんでした";
  }
};

export function BrowserCard({ taskId }: { taskId: number }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [now, setNow] = useState(Date.now());
  const img = useRef<HTMLImageElement>(null);
  const frame = useRef<string>("");
  const box = useRef<HTMLDivElement>(null);
  const view = { width: info?.width ?? VIEW.width, height: info?.height ?? VIEW.height };
  const viewRef = useRef(view);
  viewRef.current = view;

  // カードの大きさに、ブラウザの画面を合わせる（測りが落ち着いてから送る）
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const send = () => {
      const r = el.getBoundingClientRect();
      if (r.width < 100 || r.height < 100) return;
      void post(taskId, "resize", { width: Math.round(r.width), height: Math.round(r.height) });
    };
    const ro = new ResizeObserver(() => {
      clearTimeout(t);
      t = setTimeout(send, 400);
    });
    ro.observe(el);
    t = setTimeout(send, 400);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [taskId, closed]);

  useEffect(() => {
    const es = new EventSource(`/api/apptasks/${taskId}/browser/stream`);
    es.addEventListener("frame", (e) => {
      frame.current = (e as MessageEvent).data;
      if (img.current) img.current.src = `data:image/jpeg;base64,${frame.current}`;
    });
    es.addEventListener("state", (e) => {
      const i = JSON.parse((e as MessageEvent).data) as Info;
      setInfo(i);
      setUrl((u) => (document.activeElement?.id === "browser-url" ? u : i.url === "about:blank" ? "" : i.url));
    });
    es.addEventListener("closed", (e) => {
      setClosed((JSON.parse((e as MessageEvent).data) as { reason: string }).reason);
      es.close();
    });
    return () => es.close();
  }, [taskId]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // 指・マウスの操作: ちょんと押す＝タップ、ドラッグ＝スクロール（指に付いてくる向き）、ホイール＝スクロール
  const drag = useRef<{ x: number; y: number; lastY: number; moved: boolean; at: number } | null>(null);
  const scrollBy = useCallback(
    (clientDy: number, rect: DOMRect) => {
      const v = viewRef.current;
      const scale = v.width / Math.max(1, containedRect(rect, v).width);
      void post(taskId, "input", { kind: "scroll", x: Math.round(v.width / 2), y: Math.round(v.height / 2), dy: Math.round(clientDy * scale) });
    },
    [taskId],
  );
  const down = (e: React.PointerEvent<HTMLImageElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, lastY: e.clientY, moved: false, at: 0 };
  };
  const move = (e: React.PointerEvent<HTMLImageElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
    const now = Date.now();
    if (d.moved && now - d.at > 50 && Math.abs(e.clientY - d.lastY) >= 2) {
      scrollBy(d.lastY - e.clientY, e.currentTarget.getBoundingClientRect());
      d.lastY = e.clientY;
      d.at = now;
    }
  };
  const up = (e: React.PointerEvent<HTMLImageElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    const p = toViewPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect(), viewRef.current);
    if (p) void post(taskId, "input", { kind: "click", ...p });
  };
  const wheelAt = useRef(0);
  const wheel = (e: React.WheelEvent<HTMLImageElement>) => {
    const now = Date.now();
    if (now - wheelAt.current < 50) return;
    wheelAt.current = now;
    scrollBy(Math.max(-600, Math.min(600, e.deltaY)), e.currentTarget.getBoundingClientRect());
  };
  const scroll = (dy: number) => void post(taskId, "input", { kind: "scroll", x: Math.round(view.width / 2), y: Math.round(view.height / 2), dy });
  const key = (k: string) => void post(taskId, "input", { kind: "key", key: k });
  const send = () => {
    if (!text) return;
    void post(taskId, "input", { kind: "text", text });
    setText("");
  };
  const tabs = info?.tabs ?? [];
  const tabLabel = (t: TabInfo) => t.title || (t.url === "about:blank" || !t.url ? "新しいタブ" : t.url.replace(/^https?:\/\//, ""));
  const run = (p: Promise<string | null>) => void p.then((m) => setErr(m ?? ""));
  const btn = "flex h-8 min-w-8 items-center justify-center rounded-lg border border-line bg-panel px-2 text-[12.5px] text-ink hover:bg-chip";

  if (closed) return <div className="p-4 text-[13px] text-mute">ブラウザは閉じました（{closed}）。エージェントが開くと、またここに出ます。</div>;
  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5 p-2">
      <div role="tablist" aria-label="タブ" className="flex flex-none items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((t) => (
          <div key={t.id} role="tab" aria-selected={t.id === info?.active} className={`flex h-7 max-w-[9rem] flex-none items-center gap-1 rounded-lg border pl-2 pr-1 text-[12px] ${t.id === info?.active ? "border-ink bg-panel text-ink" : "border-line bg-chip text-mute"}`}>
            <button type="button" className="min-w-0 truncate text-left" title={t.url} onClick={() => t.id !== info?.active && run(post(taskId, `tabs/${t.id}/activate`, {}))}>{tabLabel(t)}</button>
            <button type="button" aria-label={`タブを閉じる: ${tabLabel(t)}`} className="flex size-5 flex-none items-center justify-center rounded text-mute hover:bg-line" onClick={() => run(post(taskId, `tabs/${t.id}`, null, "DELETE"))}>×</button>
          </div>
        ))}
        <button type="button" aria-label="新しいタブ" title={tabs.length >= 5 ? "タブは 5 つまで" : "新しいタブ"} disabled={tabs.length >= 5} className="flex h-7 w-7 flex-none items-center justify-center rounded-lg border border-line bg-panel text-[14px] text-ink hover:bg-chip disabled:opacity-40" onClick={() => run(post(taskId, "tabs", {}))}>＋</button>
      </div>
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim()) void post(taskId, "navigate", { url: url.trim() }).then((m) => setErr(m ?? ""));
        }}
      >
        <button type="button" aria-label="戻る" className={btn} onClick={() => run(post(taskId, "input", { kind: "back" }))}>◀</button>
        <button type="button" aria-label="進む" className={btn} onClick={() => run(post(taskId, "input", { kind: "forward" }))}>▶</button>
        <button type="button" aria-label="読み直す" className={btn} onClick={() => run(post(taskId, "input", { kind: "reload" }))}>⟳</button>
        <input id="browser-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="URL（https://…）" aria-label="URL" inputMode="url" className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink" />
        <button type="submit" className={btn}>開く</button>
        <button type="button" aria-label="ブラウザを閉じる" className={btn} onClick={() => void fetch(`/api/apptasks/${taskId}/browser`, { method: "DELETE" })}>閉じる</button>
      </form>
      <div ref={box} className="relative min-h-[160px] flex-1 overflow-hidden rounded-lg bg-black/5">
        <img ref={img} alt={info?.title || "ブラウザの画面"} draggable={false} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => (drag.current = null)} onWheel={wheel} className="absolute inset-0 size-full cursor-pointer select-none object-contain [touch-action:none]" />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" aria-label="上へスクロール" className={btn} onClick={() => scroll(-500)}>▲</button>
        <button type="button" aria-label="下へスクロール" className={btn} onClick={() => scroll(500)}>▼</button>
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && send()} placeholder="選んだ欄に入力" aria-label="入力する文字" className="h-8 min-w-[6rem] flex-1 rounded-lg border border-line bg-panel px-2 text-[13px] text-ink" />
        <button type="button" className={btn} onClick={send}>入力</button>
        <button type="button" aria-label="Enter" className={btn} onClick={() => key("Enter")}>⏎</button>
        <button type="button" aria-label="Backspace" className={btn} onClick={() => key("Backspace")}>⌫</button>
      </div>
      {err && <div role="alert" className="text-[12px] text-orange">{err}</div>}
      <div className="truncate text-[11px] text-mute">{info?.title || "読み込み中…"}{info ? ` · 残り ${remaining(info.expiresAt, now)}` : ""}</div>
    </div>
  );
}
