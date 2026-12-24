// 持ち主のカード（呼び名・肩書き・色・顔）と、その画像
import { hermesAvatarFile } from "../agent-avatars";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AppSettings } from "../settings";
import type { RouteContext } from "./context";


const AVATAR_MAX = 2 * 1024 * 1024;

/** 中身の先頭で種類を決める（送られてきた種類は信じない）。SVG は入れない（スクリプトを含められるので） */
export function avatarExt(b: Uint8Array): "png" | "jpg" | "webp" | null {
  const at = (s: number[], off = 0) => s.every((x, i) => b[off + i] === x);
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (at([0xff, 0xd8, 0xff])) return "jpg";
  if (at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  return null;
}
const AVATAR_TYPE = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;
const AVATAR_FILE = /^[a-z0-9_-]{1,32}-[0-9]{1,16}\.(png|jpg|webp)$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;

export function aboutRoutes({ app, cfg, hub, store }: RouteContext) {
  const dir = () => join(cfg.dataDir, "avatars");

  app.patch("/api/about", async (c) => {
    const b = await c.req.json<{ owner?: unknown; title?: unknown; color?: unknown; avatar?: unknown }>().catch(() => ({}) as { owner?: unknown; title?: unknown; color?: unknown; avatar?: unknown });
    const settings = new AppSettings(store.db);
    if (b.owner !== undefined) {
      const owner = typeof b.owner === "string" ? b.owner.trim().slice(0, 40) : "";
      if (!owner) return c.json({ ok: false, error: "呼び名が空" }, 400);
      settings.set("owner", owner);
      cfg.ownerName = owner;
    }
    if (typeof b.title === "string") settings.set("owner_title", b.title.trim().slice(0, 40));
    if (b.color !== undefined) {
      if (typeof b.color !== "string" || !COLOR.test(b.color)) return c.json({ ok: false, error: "色が不正" }, 400);
      settings.set("owner_color", b.color);
    }
    if (b.avatar === null) settings.set("owner_avatar", "");
    hub.changed();
    return c.json({ ok: true, owner: cfg.ownerName });
  });

  app.post("/api/about/avatar", async (c) => {
    const f = (await c.req.formData().catch(() => null))?.get("file");
    if (!f || typeof f === "string") return c.json({ ok: false, error: "画像が要る" }, 400);
    if (f.size > AVATAR_MAX) return c.json({ ok: false, error: "2MB まで" }, 400);
    const data = new Uint8Array(await f.arrayBuffer());
    const ext = avatarExt(data);
    if (!ext) return c.json({ ok: false, error: "PNG・JPEG・WebP だけ" }, 400);
    mkdirSync(dir(), { recursive: true });
    const name = `owner-${Date.now()}.${ext}`;
    await Bun.write(join(dir(), name), data);
    new AppSettings(store.db).set("owner_avatar", `/api/avatars/${name}`);
    return c.json({ ok: true });
  });

  // カードの画像の受け渡し（APK の WebView は blob を保存できないので、URL にして保存する）。短い間だけメモリに置く
  const cardImages = new Map<string, Uint8Array>();
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  app.post("/api/about/card-image", async (c) => {
    const data = new Uint8Array(await c.req.arrayBuffer());
    if (data.length > AVATAR_MAX * 4 || !PNG.every((x, i) => data[i] === x)) return c.json({ ok: false, error: "PNG だけ" }, 400);
    const id = crypto.randomUUID();
    cardImages.set(id, data);
    setTimeout(() => cardImages.delete(id), 120_000).unref?.();
    return c.json({ id });
  });
  app.get("/api/about/card-image/:id", (c) => {
    const data = cardImages.get(c.req.param("id"));
    if (!data) return c.text("not found", 404);
    return c.body(data as Uint8Array<ArrayBuffer>, 200, { "Content-Type": "image/png", "Content-Disposition": "attachment; filename*=UTF-8''inkvault-card.png" });
  });

  // エージェントの顔（Hermes で設定したもの）。URL の v= が更新時刻なので、変わるたびに取り直される
  app.get("/api/agent-avatar/:id", async (c) => {
    const f = hermesAvatarFile(cfg.hermesHome, c.req.param("id"));
    if (!f || !cfg.profiles.some((p) => p.id === c.req.param("id"))) return c.text("not found", 404);
    return new Response(Bun.file(f.path), { headers: { "Content-Type": f.type, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable" } });
  });

  app.get("/api/avatars/:file", async (c) => {
    const name = c.req.param("file");
    if (!AVATAR_FILE.test(name)) return c.text("not found", 404);
    const f = Bun.file(join(dir(), name));
    if (!(await f.exists())) return c.text("not found", 404);
    return new Response(f, { headers: { "Content-Type": AVATAR_TYPE[name.split(".").pop() as keyof typeof AVATAR_TYPE], "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable" } });
  });
}
