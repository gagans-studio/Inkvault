// vault のオフライン。メモ（memo-db.tsx）と同じ仕組み（MemoSync）を、vault の API と別の端末側の保存に向けて使う。
// 端末に置くのは本文が暗号文のままの写し（鍵は端末に置かない）。題・タグ・プロジェクトは一覧用に平文で持つ（サーバーにある分と同じ）。
// オフラインでできること: 開く・一覧・探す・既存の項目の編集（鍵を開いてあれば）。新しい項目を作る・アーカイブ・削除は、つながっているときだけ
// （暗号文が番号に結び付くため、番号が決まる前には暗号化できない）。
import { useSyncExternalStore } from "react";
import type { Memo, MemoList } from "../shared/types";
import { ing } from "./dots";
import { createIdb, VAULT_DB_NAME } from "./memo-idb";
import { type LocalListOptions, type MemoApi, type MemoFields, MemoSync, type SyncStatus } from "./memo-sync";
import * as vault from "./memo-vault";

const TIMEOUT_MS = 8000;
const EVERY_MS = 30_000;

const idb = createIdb(globalThis.indexedDB, VAULT_DB_NAME);

async function call<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), headers: init.body ? { "Content-Type": "application/json" } : undefined });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return (await res.json()) as T;
}

const api: MemoApi = {
  create: (f) => call<Memo>("/api/vault", { method: "POST", body: JSON.stringify(f) }),
  update: (id, f: MemoFields, base) => call<Memo>(`/api/vault/${id}`, { method: "PUT", body: JSON.stringify({ ...f, ...(base === null ? {} : { baseUpdatedAt: base }) }) }),
  get: (id) => call<Memo>(`/api/vault/${id}`),
  changedSince: (since) => call<Memo[]>(`/api/vault-sync?since=${since}`),
  deletedSince: (since) => call<number[]>(`/api/vault-deleted?since=${since}`),
  /** 衝突・削除のあとの控え: 新しい項目を作り、元の本文を開いて新しい番号で暗号化し直す。鍵が閉じていれば失敗して、次の同期でやり直す */
  copy: async (from, f) => {
    if (from.kind !== "template" && from.body && !vault.isUnlocked()) throw Object.assign(new Error("鍵を開くと、衝突したコピーを残して送れます"), { status: 423 });
    const plain = from.kind === "template" || !from.body ? from.body : await vault.decrypt(from.id, from.body);
    const made = await call<Memo>("/api/vault", { method: "POST", body: JSON.stringify({ ...f, body: undefined, kind: from.kind ?? "item" }) });
    if (!plain) return made;
    const body = from.kind === "template" ? plain : await vault.encrypt(made.id, plain);
    return call<Memo>(`/api/vault/${made.id}`, { method: "PUT", body: JSON.stringify({ ...f, body, baseUpdatedAt: made.updatedAt }) });
  },
};

export const vaultSync = new MemoSync(idb, api);

let started = false;
/** 開いたとき・つながったとき・戻ったとき・30秒ごとに同期する */
export function startVaultSync() {
  if (started || typeof indexedDB === "undefined") return;
  started = true;
  const run = () => void vaultSync.run();
  run();
  addEventListener("online", run);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && run());
  setInterval(() => document.visibilityState === "visible" && run(), EVERY_MS);
  // 鍵を開けたとき、鍵が閉じていて進まなかった控えをやり直す
  vault.subscribe(() => vault.isUnlocked() && run());
}

export function useVaultSyncStatus(): SyncStatus {
  return useSyncExternalStore((fn) => vaultSync.subscribe(fn), () => vaultSync.status);
}

/** サーバーの一覧。届かなければ端末の写しから作る */
export async function vaultList(p: URLSearchParams): Promise<MemoList> {
  try {
    return await call<MemoList>(`/api/vault?${p}`);
  } catch (e) {
    if ((e as { status?: number }).status !== undefined) throw e;
    return localVaultList(p);
  }
}

export function localVaultList(p: URLSearchParams): Promise<MemoList> {
  const kind = p.get("kind");
  const o: LocalListOptions = { q: p.get("q") ?? "", project: p.get("project"), tag: p.get("tag"), projects: p.getAll("projects"), tags: p.getAll("tags").filter(Boolean), tagMode: p.get("tagMode") === "or" ? "or" : "and", archived: p.get("archived") === "1", parent: Number(p.get("parent")) || null, ...(kind === "template" || kind === "item" ? { kind } : {}) };
  return vaultSync.list(o);
}

/** 1件。届かなければ端末の写し（送っていない変更があれば、それが最新） */
export async function vaultGet(id: number): Promise<Memo> {
  const local = await vaultSync.get(id);
  if (local && (await vaultSync.isPending(id))) return local;
  try {
    const m = await call<Memo>(`/api/vault/${id}`);
    await vaultSync.adopt(m);
    return m;
  } catch (e) {
    if ((e as { status?: number }).status !== undefined) throw e;
    if (local) return local;
    throw new Error("オフラインで、この端末にはまだ写しがありません");
  }
}

/** 同期の様子。問題がなければ何も出さない */
export function VaultSyncBadge() {
  const s = useVaultSyncStatus();
  const text = s.offline ? (s.pending ? `オフライン · 未同期 ${s.pending} 件` : "オフライン") : s.error ? `同期できない · 未同期 ${s.pending} 件` : s.pending ? `未同期 ${s.pending} 件` : null;
  if (!text) return null;
  return (
    <button onClick={() => void vaultSync.run()} aria-label={`${text}。押して同期する`} className={`min-h-7 rounded-pill px-2.5 text-[11.5px] font-semibold ${s.error ? "bg-orange-soft text-orange-ink" : "bg-chip text-ink-2"}`}>
      {s.syncing ? ing("同期中…") : text}
    </button>
  );
}
