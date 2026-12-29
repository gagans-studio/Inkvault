// 誰が記帳したか（タスクの createdBy・メモの author・履歴の author）を、プロフィール画像つきで出す。
// 書き手の名前は「app」（オーナー）・「reki」・「hermes/reki」・「imported:…」・「github」など。エージェントの一覧は
// 画面ごとに取らず、スナップショットが届くたびにここへ写して共有する（一覧の行ごとに通信しない）。
import { useSyncExternalStore } from "react";
import { type AgentProfile, CLAUDE_AGENT, findProfile } from "../shared/types";
import { claudeName } from "./identity";
import { Avatar, ME } from "./ui";

const SNAP_KEY = "gh-last-snapshot";
let agents: AgentProfile[] = (() => {
  try {
    const s = JSON.parse(localStorage.getItem(SNAP_KEY) ?? "null") as { agents?: AgentProfile[] } | null;
    return Array.isArray(s?.agents) ? s.agents : [];
  } catch {
    return [];
  }
})();
const listeners = new Set<() => void>();

/** スナップショットが届いたとき（api.ts から） */
export function setAuthorAgents(next: AgentProfile[]) {
  if (next === agents) return;
  agents = next;
  for (const fn of listeners) fn();
}

export const useAuthorAgents = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => agents,
  );

const FIXED: Record<string, { name: string; initial: string; color: string }> = {
  github: { name: "GitHub", initial: "G", color: "var(--color-unknown)" },
  kanban: { name: "カンバン", initial: "K", color: "var(--color-unknown)" },
  system: { name: "システム", initial: "S", color: "var(--color-unknown)" },
};

/** 書き手の名前 → 表示用のプロフィール（画像があれば画像つき）。名前の後ろの名乗り（hermes/reki）は、後ろ・前の順で探す */
export function authorProfile(list: AgentProfile[], author: string): AgentProfile {
  if (author === "app" || author === "me") return ME;
  if (author === CLAUDE_AGENT) return { id: author, name: claudeName(), initial: "C", color: "var(--color-unknown)" };
  const fixed = FIXED[author];
  if (fixed) return { id: author, ...fixed };
  if (author.startsWith("imported:")) {
    const n = author.slice("imported:".length) || "取り込み";
    return { id: author, name: n, initial: [...n][0] ?? "?", color: "var(--color-unknown)" };
  }
  const parts = author.split("/").filter(Boolean);
  for (const id of [...parts].reverse()) {
    const hit = findProfile(list, id);
    if (hit) return { ...hit, id };
  }
  const last = parts[parts.length - 1] ?? author;
  return { id: author, name: last, initial: [...last][0]?.toUpperCase() ?? "?", color: "var(--color-unknown)" };
}

/** 書き手の丸（画像）。name を付けると名前も並べる。一覧は丸だけ（名前はホバー・読み上げ） */
export function Author({ a, size = 16, name = false, className = "" }: { a: string; size?: number; name?: boolean; className?: string }) {
  const p = authorProfile(useAuthorAgents(), a);
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 align-middle ${className}`} title={`記帳: ${p.name}`}>
      <Avatar p={p} size={size} alive={false} />
      {name ? <span className="min-w-0 truncate">{p.name}</span> : <span className="sr-only">{p.name}が記帳</span>}
    </span>
  );
}

/** 顔だけ（大きめ）。話す相手のボタンなど */
export function AgentFace({ id, size = 40 }: { id: string; size?: number }) {
  const p = authorProfile(useAuthorAgents(), id);
  return <Avatar p={p} size={size} alive={false} />;
}

/** 役割を、小さな大文字・字間広めで添える（無ければ出さない） */
export function AgentRole({ id, on }: { id: string; on?: boolean }) {
  const p = authorProfile(useAuthorAgents(), id);
  if (!p.role) return null;
  return <span className={`mt-1 truncate text-[9.5px] font-semibold uppercase leading-none tracking-[0.16em] ${on ? "text-paper/70" : "text-mute"}`}>{p.role}</span>;
}
