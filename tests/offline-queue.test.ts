import { describe, expect, test } from "bun:test";
import { flushQueue, postOrQueue, readQueue, type QueueEnv } from "../src/web/offline-queue";

function env(handler: (url: string, body: string) => Response | Error) {
  const m = new Map<string, string>();
  const calls: string[] = [];
  const e: QueueEnv = {
    storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) },
    fetch: async (url: string, init: RequestInit) => {
      calls.push(`${url} ${init.body}`);
      const r = handler(url, String(init.body));
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return { e, calls, m };
}
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

describe("オフラインの送信待ち", () => {
  test("つながっていれば、そのまま送って積まない", async () => {
    const { e, m } = env(() => json(200, { ok: true }));
    const r = await postOrQueue(e, "/api/x", { a: 1 });
    expect(r.queued).toBe(false);
    expect(m.size).toBe(0);
  });

  test("回線の失敗は積む。サーバーの失敗（4xx）は積まず返す", async () => {
    const off = env(() => new TypeError("Failed to fetch"));
    expect((await postOrQueue(off.e, "/api/cards/k/act", { option: "ok" }, "k")).queued).toBe(true);
    expect(readQueue(off.e.storage)).toMatchObject([{ url: "/api/cards/k/act", card: "k" }]);
    const bad = env(() => json(400, { error: "x" }));
    const r = await postOrQueue(bad.e, "/api/x", {});
    expect(r.queued === false && r.res.status).toBe(400);
    expect(readQueue(bad.e.storage)).toEqual([]);
  });

  test("つながったら古い順に送って空になる", async () => {
    let online = false;
    const { e, calls } = env(() => (online ? json(200, { ok: true }) : new TypeError("off")));
    await postOrQueue(e, "/a", { n: 1 });
    await postOrQueue(e, "/b", { n: 2 });
    expect((await flushQueue(e)).left).toBe(2); // まだ届かない: 残す
    online = true;
    calls.length = 0;
    const r = await flushQueue(e);
    expect(r).toMatchObject({ sent: 2, left: 0, rejected: [] });
    expect(calls).toEqual(['/a {"n":1}', '/b {"n":2}']);
  });

  test("404（もう済み）は黙って外し、400 は断られた印つきで外す。5xx は止めて残す", async () => {
    let mode: "mixed" | "down" = "mixed";
    const { e } = env((url) => (mode === "down" ? json(503) : url === "/gone" ? json(404) : url === "/bad" ? json(400, { error: "形が違う" }) : json(200)));
    e.storage.setItem("inkvault-offline-queue", JSON.stringify(["/gone", "/bad", "/ok"].map((url, i) => ({ id: String(i), at: i, url, body: "{}" }))));
    const r = await flushQueue(e);
    expect(r.sent).toBe(1);
    expect(r.rejected).toMatchObject([{ status: 400, error: "形が違う" }]);
    expect(r.left).toBe(0);
    e.storage.setItem("inkvault-offline-queue", JSON.stringify([{ id: "z", at: 1, url: "/ok", body: "{}" }]));
    mode = "down";
    expect((await flushQueue(e)).left).toBe(1);
  });

  test("壊れた保存内容は空として扱う。同時に呼んでも二重に送らない", async () => {
    const { e, calls } = env(() => json(200));
    e.storage.setItem("inkvault-offline-queue", "{oops");
    expect(readQueue(e.storage)).toEqual([]);
    e.storage.setItem("inkvault-offline-queue", JSON.stringify([{ id: "1", at: 1, url: "/a", body: "{}" }]));
    await Promise.all([flushQueue(e), flushQueue(e)]);
    expect(calls.length).toBe(1);
  });
});
