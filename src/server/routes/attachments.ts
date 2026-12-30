// 添付の写真（画面用ルート）。入れる・見るは、ログインした画面だけ。
import { AttachmentError, MAX_ATTACHMENT } from "../attachments";
import type { RouteContext } from "./context";

/** 1分に入れられる枚数（暴走の歯止め） */
const UPLOAD_PER_MIN = 60;
const body = (u: Uint8Array) => u as unknown as BodyInit;

export function attachmentsRoutes({ app, attachments }: RouteContext) {
  const uploads: number[] = [];

  // 入れる: 本文が写真そのもの。?kind=task&owner=12&name=photo.jpg
  app.post("/api/attachments", async (c) => {
    if (!attachments) return c.json({ ok: false, error: "添付は使えない" }, 404);
    try {
      const now = Date.now();
      while (uploads.length && now - uploads[0] > 60_000) uploads.shift();
      if (uploads.length >= UPLOAD_PER_MIN) throw new AttachmentError("短い間に入れすぎ。少し待ってください", 429);
      const len = Number(c.req.header("content-length") ?? "0");
      if (len > MAX_ATTACHMENT + 1024) throw new AttachmentError("大きすぎる", 413);
      const data = new Uint8Array(await c.req.arrayBuffer());
      uploads.push(now);
      const a = await attachments.save({ kind: c.req.query("kind") ?? "", owner: c.req.query("owner") ?? "", name: c.req.query("name") ?? "", data, by: "app" });
      return c.json({ ok: true, id: a.id, url: `/api/attachments/${a.id}`, name: a.name, mime: a.mime, bytes: a.bytes });
    } catch (e) {
      const status = e instanceof AttachmentError ? e.status : 500;
      return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status });
    }
  });

  // 見る: <img> が読む。変わらないので、端末に残してよい
  app.get("/api/attachments/:id", async (c) => {
    const r = await attachments?.read(c.req.param("id"));
    if (!r) return c.json({ ok: false, error: "この添付は無い" }, 404);
    return new Response(body(r.data), {
      headers: {
        "Content-Type": r.meta.mime,
        "Content-Disposition": `${r.meta.mime === "application/octet-stream" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(r.meta.name)}`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, max-age=31536000, immutable",
        "Content-Length": String(r.data.length),
      },
    });
  });
}
