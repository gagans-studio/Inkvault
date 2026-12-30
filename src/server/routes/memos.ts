// メモ
import { type Context } from "hono";
import { MEMO_BOX_HEADERS, MEMO_BOX_HTML } from "../memo-box";
import { MemoError } from "../memos";
import type { RouteContext } from "./context";

export function memosRoutes({ app, memos, vault }: RouteContext) {
  // メモの ```html の箱の中身を出すページ（sandbox の iframe からだけ開く）
  app.get("/memo-box", () => new Response(MEMO_BOX_HTML, { headers: MEMO_BOX_HEADERS }));
  // ---- メモ（TASK-174）----
  const memoFail = (c: Context, e: unknown) =>
    c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, e instanceof MemoError ? e.status : 500);
  const memoId = (c: Context) => {
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id <= 0) throw new MemoError("不正なメモID", 400);
    return id;
  };
  type MemoBody = { title?: unknown; body?: unknown; project?: unknown; tags?: unknown; aliases?: unknown; baseUpdatedAt?: unknown; parentId?: unknown; headerImage?: unknown; kind?: unknown };
  const memoInput = (b: MemoBody) => ({
    title: typeof b.title === "string" ? b.title : undefined,
    body: typeof b.body === "string" ? b.body : undefined,
    project: typeof b.project === "string" || b.project === null ? b.project : undefined,
    tags: Array.isArray(b.tags) ? (b.tags as string[]) : undefined,
    aliases: Array.isArray(b.aliases) ? (b.aliases as string[]) : undefined,
    headerImage: typeof b.headerImage === "string" || b.headerImage === null ? b.headerImage : undefined,
    baseUpdatedAt: typeof b.baseUpdatedAt === "number" ? b.baseUpdatedAt : undefined,
    kind: b.kind === "template" ? ("template" as const) : b.kind === "item" ? ("item" as const) : undefined,
  });
  // 鍵束（E2EE のマスター鍵を、メモパスワード・回復コード・指紋で包んだもの）。サーバーは中身を読めない。vault の鍵
  const keyringRoutes = (path: string) => {
    app.get(path, (c) => {
      if (!vault) return c.json({ ok: false, error: "vault は使えない" }, 404);
      return c.json(vault.keyring() ?? { keyring: null, updatedAt: 0 });
    });
    app.put(path, async (c) => {
      try {
        if (!vault) throw new MemoError("vault は使えない", 404);
        const b = await c.req.json<{ keyring?: unknown; baseUpdatedAt?: unknown }>().catch(() => ({}) as { keyring?: unknown; baseUpdatedAt?: unknown });
        return c.json(vault.putKeyring(b.keyring, typeof b.baseUpdatedAt === "number" ? b.baseUpdatedAt : undefined));
      } catch (e) {
        return memoFail(c, e);
      }
    });
  };
  keyringRoutes("/api/vault/keyring");
  keyringRoutes("/api/memo-keyring"); // 前の版の画面（開きっぱなしのタブ・古い APK）用
  app.get("/api/memos-sync", (c) => {
    if (!memos) return c.json({ ok: false, error: "メモは使えない" }, 404);
    return c.json(memos.changedSince(Number(c.req.query("since") ?? 0) || 0));
  });
  app.get("/api/memos-deleted", (c) => {
    if (!memos) return c.json({ ok: false, error: "メモは使えない" }, 404);
    return c.json(memos.deletedSince(Number(c.req.query("since") ?? 0) || 0));
  });
  // vault の端末側の保存（オフライン）用。本文は暗号文のまま返す
  app.get("/api/vault-sync", (c) => {
    if (!vault) return c.json({ ok: false, error: "vault は使えない" }, 404);
    return c.json(vault.changedSince(Number(c.req.query("since") ?? 0) || 0));
  });
  app.get("/api/vault-deleted", (c) => {
    if (!vault) return c.json({ ok: false, error: "vault は使えない" }, 404);
    return c.json(vault.deletedSince(Number(c.req.query("since") ?? 0) || 0));
  });
  for (const [base, store] of [["/api/memos", memos], ["/api/vault", vault]] as const) {
  app.get(`${base}`, (c) => {
      if (!store) return c.json({ ok: false, error: "メモは使えない" }, 404);
      const project = c.req.query("project");
      return c.json(
        store.list({
          q: (c.req.query("q") ?? "").slice(0, 200),
          project: project === undefined ? null : project,
          tag: c.req.query("tag") || null,
          projects: c.req.queries("projects"),
          tags: c.req.queries("tags")?.filter(Boolean),
          tagMode: c.req.query("tagMode") === "or" ? "or" : "and",
          archived: c.req.query("archived") === "1",
          kind: c.req.query("kind") === "template" ? "template" : c.req.query("kind") === "item" ? "item" : undefined,
          parent: Number(c.req.query("parent")) || null,
        }),
      );
    });
    app.get(`${base}/:id`, (c) => {
      try {
        const m = store?.get(memoId(c));
        return m ? c.json(m) : c.json({ ok: false, error: "このメモは無い" }, 404);
      } catch (e) {
        return memoFail(c, e);
      }
    });
    app.get(`${base}/:id/history`, (c) => {
      try {
        if (!store) throw new MemoError("メモは使えない", 404);
        return c.json(store.history(memoId(c)));
      } catch (e) {
        return memoFail(c, e);
      }
    });
    app.post(`${base}`, async (c) => {
      try {
        if (!store) throw new MemoError("メモは使えない", 404);
        const b = await c.req.json<MemoBody>().catch(() => ({}) as MemoBody);
        return c.json(store.create({ ...memoInput(b), parentId: typeof b.parentId === "number" && b.parentId > 0 ? b.parentId : null }, "app"));
      } catch (e) {
        return memoFail(c, e);
      }
    });
    app.put(`${base}/:id`, async (c) => {
      try {
        if (!store) throw new MemoError("メモは使えない", 404);
        return c.json(store.update(memoId(c), memoInput(await c.req.json<MemoBody>().catch(() => ({}))), "app"));
      } catch (e) {
        return memoFail(c, e);
      }
    });
    app.post(`${base}/:id/parent`, async (c) => {
      try {
        if (!store) throw new MemoError("メモは使えない", 404);
        const b = await c.req.json<{ parent?: unknown }>().catch(() => ({}) as { parent?: unknown });
        if (b.parent !== null && !(typeof b.parent === "number" && Number.isSafeInteger(b.parent) && b.parent > 0)) throw new MemoError("親の指定が不正", 400);
        return c.json(store.setParent(memoId(c), b.parent as number | null));
      } catch (e) {
        return memoFail(c, e);
      }
    });
    app.post(`${base}/:id/:op{archive|restore}`, (c) => {
      try {
        if (!store) throw new MemoError("メモは使えない", 404);
        return c.json(store.setArchived(memoId(c), c.req.param("op") === "archive", "app"));
      } catch (e) {
        return memoFail(c, e);
      }
    });
    app.post(`${base}/:id/:op{pin|unpin}`, (c) => {
      try {
        if (!store) throw new MemoError("メモは使えない", 404);
        return c.json(store.setPinned(memoId(c), c.req.param("op") === "pin"));
      } catch (e) {
        return memoFail(c, e);
      }
    });
    app.delete(`${base}/:id`, (c) => {
      try {
        if (!store) throw new MemoError("メモは使えない", 404);
        store.delete(memoId(c));
        return c.json({ ok: true });
      } catch (e) {
        return memoFail(c, e);
      }
    });
  }
}
