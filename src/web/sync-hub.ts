// メモ・タスク・vault の同期の様子を1つにまとめて、上のバー（StatusHub）へ渡す。
import { useSyncExternalStore } from "react";
import { memoSync } from "./memo-db";
import { taskSync } from "./task-db";
import { vaultSync } from "./vault-db";
import { summarizeSync, type SyncSummary } from "./sync-summary";

export interface SyncHub extends SyncSummary {
  /** 全部、いますぐ同期する */
  run: () => void;
}

const run = () => {
  void memoSync.run();
  void taskSync.run();
  void vaultSync.run();
};

// 3つの同期のどれが変わっても作り直す。値は変わったときだけ新しくする（useSyncExternalStore が毎回違う物を見て回り続けないように）
let cache: { key: string; value: SyncHub } | null = null;
function snapshot(): SyncHub {
  const parts = [
    { label: "メモ", s: memoSync.status },
    { label: "タスク", s: taskSync.status },
    { label: "vault", s: vaultSync.status },
  ];
  const sum = summarizeSync(parts);
  const key = JSON.stringify(sum);
  if (cache?.key !== key) cache = { key, value: { ...sum, run } };
  return cache.value;
}

function subscribe(fn: () => void): () => void {
  const offs = [memoSync.subscribe(fn), taskSync.subscribe(fn), vaultSync.subscribe(fn)];
  return () => offs.forEach((off) => off());
}

export function useSyncHub(): SyncHub {
  return useSyncExternalStore(subscribe, snapshot);
}
