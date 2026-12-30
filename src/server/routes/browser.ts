// ブラウザカード（画面用ルート＝Tailscale の本人確認の内側だけ）。見る（画面の流れ）・操作・移動・閉じるはここにしかない。
// エージェントが使える MCP は「開く・閉じる」まで（agent-ops.ts の task.browser_open / browser_close）。
// VPS の中から来たもの（エージェントなど）は、入口の本人確認（auth.ts）で 403 になるので、ここへは届かない。
import { streamSSE } from "hono/streaming";
import { BrowserError, type BrowserInput } from "../browser";
import { TaskError } from "../tasks";
import type { RouteContext } from "./context";

/** 1分に送れる操作の数（暴走の歯止め） */
const INPUT_PER_MIN = 600;

export function browserRoutes({ app, tasks, browser }: RouteContext) {
  const inputs: number[] = [];
  const idOf = (v: string) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n <= 0) throw new TaskError("不正なタスクID", 400);
    if (!tasks?.get(n)) throw new TaskError("このタスクは無い", 404);
    return n;
  };
  const fail = (e: unknown) => {
    const status = e instanceof TaskError || e instanceof BrowserError ? e.status : 500;
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status });
  };

  // 開いているか（タブを出すかどうか）
  app.get("/api/apptasks/:id/browser", (c) => {
    try {
      const id = idOf(c.req.param("id"));
      return c.json({ enabled: !!browser, session: browser?.get(id) ?? null });
    } catch (e) {
      return fail(e);
    }
  });

  // 画面の流れ（SSE）: state（URL・題・期限）/ frame（JPEG の base64）/ closed
  app.get("/api/apptasks/:id/browser/stream", (c) => {
    let id: number;
    try {
      id = idOf(c.req.param("id"));
    } catch (e) {
      return fail(e) as Response;
    }
    if (!browser?.get(id)) return c.json({ ok: false, error: "ブラウザは開いていない" }, 404);
    return streamSSE(c, async (stream) => {
      let alive = true;
      const queue: { event: string; data: string }[] = [];
      let wake: (() => void) | null = null;
      const push = (event: string, data: string) => {
        // 画面は遅れたら古い1枚を捨てて、いちばん新しい1枚だけ残す
        if (event === "frame") for (let i = queue.length - 1; i >= 0; i--) if (queue[i].event === "frame") queue.splice(i, 1);
        queue.push({ event, data });
        wake?.();
      };
      const off = browser.subscribe(id, (e) => {
        if (e.type === "frame") push("frame", e.data);
        else if (e.type === "state") push("state", JSON.stringify(e.info));
        else {
          push("closed", JSON.stringify({ reason: e.reason }));
        }
      });
      stream.onAbort(() => {
        alive = false;
        off?.();
        wake?.();
      });
      while (alive) {
        const m = queue.shift();
        if (m) {
          await stream.writeSSE(m);
          if (m.event === "closed") break;
        } else await new Promise<void>((r) => { wake = r; setTimeout(r, 25_000); });
        if (alive && !queue.length && !browser.get(id)) break;
      }
      off?.();
    });
  });

  app.post("/api/apptasks/:id/browser/input", async (c) => {
    try {
      const id = idOf(c.req.param("id"));
      if (!browser) throw new TaskError("ブラウザカードは使えない", 404);
      const now = Date.now();
      while (inputs.length && now - inputs[0] > 60_000) inputs.shift();
      if (inputs.length >= INPUT_PER_MIN) throw new TaskError("操作が多すぎる。少し待ってください", 409);
      inputs.push(now);
      await browser.input(id, (await c.req.json()) as BrowserInput);
      return c.json({ ok: true });
    } catch (e) {
      return fail(e);
    }
  });

  // 画面の大きさをカードに合わせる（画面の測りを送る）
  app.post("/api/apptasks/:id/browser/resize", async (c) => {
    try {
      const id = idOf(c.req.param("id"));
      if (!browser) throw new TaskError("ブラウザカードは使えない", 404);
      const b = await c.req.json<{ width?: unknown; height?: unknown }>();
      return c.json({ ok: true, session: await browser.resize(id, Number(b.width), Number(b.height)) });
    } catch (e) {
      return fail(e);
    }
  });

  app.post("/api/apptasks/:id/browser/navigate", async (c) => {
    try {
      const id = idOf(c.req.param("id"));
      if (!browser) throw new TaskError("ブラウザカードは使えない", 404);
      const b = await c.req.json<{ url?: unknown }>();
      await browser.navigate(id, typeof b.url === "string" ? b.url : "");
      return c.json({ ok: true });
    } catch (e) {
      return fail(e);
    }
  });

  // タブ: 足す（上限 5）・見るタブを替える・閉じる
  const tabOf = (v: string) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n <= 0) throw new TaskError("不正なタブ", 400);
    return n;
  };
  app.post("/api/apptasks/:id/browser/tabs", async (c) => {
    try {
      const id = idOf(c.req.param("id"));
      if (!browser) throw new TaskError("ブラウザカードは使えない", 404);
      const b = await c.req.json<{ url?: unknown }>().catch(() => ({}) as { url?: unknown });
      return c.json({ ok: true, session: await browser.newTab(id, typeof b.url === "string" ? b.url : "") });
    } catch (e) {
      return fail(e);
    }
  });
  app.post("/api/apptasks/:id/browser/tabs/:tab/activate", async (c) => {
    try {
      const id = idOf(c.req.param("id"));
      if (!browser) throw new TaskError("ブラウザカードは使えない", 404);
      return c.json({ ok: true, session: await browser.activate(id, tabOf(c.req.param("tab"))) });
    } catch (e) {
      return fail(e);
    }
  });
  app.delete("/api/apptasks/:id/browser/tabs/:tab", async (c) => {
    try {
      const id = idOf(c.req.param("id"));
      if (!browser) throw new TaskError("ブラウザカードは使えない", 404);
      await browser.closeTab(id, tabOf(c.req.param("tab")));
      return c.json({ ok: true });
    } catch (e) {
      return fail(e);
    }
  });

  app.delete("/api/apptasks/:id/browser", async (c) => {
    try {
      const id = idOf(c.req.param("id"));
      await browser?.close(id, "オーナーが閉じた");
      return c.json({ ok: true });
    } catch (e) {
      return fail(e);
    }
  });
}
