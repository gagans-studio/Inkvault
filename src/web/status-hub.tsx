// 上のバーの「接続の状況」。サーバー・メール・Beeper・エージェント・通知のつなぎを、状態に合わせたアイコンで並べる。
// 押す・長押し（PC は右クリック）で、それぞれの様子の詳しい説明が出る。つなぎ直している間（502 など）は、アイコンの周りをくるくる回す。
import { useCallback, useEffect, useState } from "react";
import { Icon } from "./ui";
import { Sheet, SheetCard } from "./sheet";
import { haptic, useLongPress } from "./touch";
import { useLinkDown } from "./link-state";
import type { SyncSummary } from "./sync-summary";

/** 端末とサーバーの同期。回す・いますぐ同期するのは親（topbar）が渡す */
export type SyncInfo = SyncSummary & { run: () => void };

type Svc = { id: string; label: string; state: "ok" | "error" | "off" | "wait"; detail: string; at: number | null };
type Entry = { id: string; label: string; icon: "wifi" | "mail" | "chat" | "bolt" | "sync"; state: "ok" | "error" | "wait"; detail: string; at: number | null; /** 待ちのとき、アイコンの周りを回すか（既定は回す） */ spin?: boolean };

const ICON: Record<string, Entry["icon"]> = { mail: "mail", beeper: "chat", agent: "bolt" };

/** サーバーが持つ、つなぎ先の様子。30秒おきと、画面に戻ったときに取り直す。取れなければ null（サーバー自体の状態は online が表す） */
function useServices(online: boolean): Svc[] | null {
  const [list, setList] = useState<Svc[] | null>(null);
  const load = useCallback(() => {
    fetch("/api/status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { services?: Svc[] }) => setList(j.services ?? []))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!online) return;
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 30_000);
    const v = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", v);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", v);
    };
  }, [online, load]);
  return list;
}

/** 状態の並び（使っていないものは出さない）。サーバーは online が false のとき（502・圏外・起動待ち）つなぎ直し中として出す */
export function buildEntries(online: boolean, services: Svc[] | null, linkDown: boolean, sync?: SyncSummary | null): Entry[] {
  const out: Entry[] = [
    online
      ? { id: "server", label: "サーバー", icon: "wifi", state: "ok", detail: "つながっています", at: null }
      : { id: "server", label: "サーバー", icon: "wifi", state: "wait", detail: "つながっていません。つなぎ直しています（圏外・サーバーの再起動中・502 など）", at: null },
  ];
  if (online) {
    for (const s of services ?? []) {
      if (s.state === "off") continue;
      out.push({ id: s.id, label: s.label, icon: ICON[s.id] ?? "bolt", state: s.state === "wait" ? "wait" : s.state, detail: s.state === "wait" ? "まだ最初の確認を待っています" : s.detail, at: s.at });
    }
  }
  if (sync) out.push({ id: "sync", label: "同期", icon: "sync", state: sync.state, detail: sync.detail, at: null, spin: sync.syncing });
  if (linkDown) out.push({ id: "notify", label: "通知", icon: "bolt", state: "error", detail: "通知のつなぎが切れています。Tailscale を確かめてください", at: null });
  return out;
}

const when = (at: number | null) => {
  if (!at) return "";
  const m = Math.round((Date.now() - at) / 60000);
  return m < 1 ? "たった今" : m < 60 ? `${m} 分前` : m < 1440 ? `${Math.round(m / 60)} 時間前` : `${Math.round(m / 1440)} 日前`;
};

function Ring({ spin }: { spin: boolean }) {
  return spin ? <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full border-2 border-orange/25 border-t-orange motion-safe:animate-spin" /> : null;
}

export function StatusHub({ online, sync }: { online: boolean; sync?: SyncInfo | null }) {
  const services = useServices(online);
  const linkDown = useLinkDown();
  const [open, setOpen] = useState(false);
  const entries = buildEntries(online, services, linkDown, sync);
  const bad = entries.some((e) => e.state === "error");
  const wait = entries.some((e) => e.state === "wait");
  const press = useLongPress(() => setOpen(true));
  // 全部問題なければ、控えめに1つだけ。問題・待ちがあるものだけ、その形で出す
  const shown = bad || wait ? entries.filter((e) => e.state !== "ok") : [];
  const summary = bad ? "接続に問題があります" : wait ? "つなぎ直し・同期待ちがあります" : "接続は問題ありません";
  return (
    <>
      <button
        type="button"
        {...press}
        onClick={() => {
          haptic("tap");
          setOpen(true);
        }}
        aria-label={`接続の状況: ${summary}`}
        title={`${summary}（押すと詳しく出ます）`}
        className="mr-0.5 flex h-8 min-w-8 items-center gap-0.5 rounded-full px-1 hover:bg-chip [-webkit-touch-callout:none]"
      >
        {shown.length === 0 ? (
          <span className="relative flex size-6 items-center justify-center text-mute">
            <Icon name="wifi" size={16} />
          </span>
        ) : (
          shown.map((e) => (
            <span key={e.id} className={`relative flex size-6 items-center justify-center rounded-full ${e.state === "error" ? "bg-orange text-white" : "text-orange"}`}>
              <Ring spin={e.spin ?? e.state === "wait"} />
              <Icon name={e.icon} size={14} />
            </span>
          ))
        )}
      </button>
      {open && (
        <Sheet label="接続の状況" onClose={() => setOpen(false)}>
          <SheetCard>
            <div className="px-4 pb-1 pt-3.5 text-[15.5px] font-semibold">接続の状況</div>
            <ul className="flex flex-col gap-1 px-3 pb-3 pt-1">
              {entries.map((e) => (
                <li key={e.id} className="flex items-start gap-3 rounded-xl bg-chip/60 px-3 py-2.5">
                  <span className={`relative mt-0.5 flex size-7 flex-none items-center justify-center rounded-full ${e.state === "error" ? "bg-orange text-white" : e.state === "wait" ? "text-orange" : "bg-approve/30 text-ink"}`}>
                    <Ring spin={e.spin ?? e.state === "wait"} />
                    <Icon name={e.icon} size={15} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2 text-[13.5px] font-semibold">
                      {e.label}
                      <span className={`text-[11.5px] font-medium ${e.state === "error" ? "text-orange-ink" : "text-mute"}`}>{e.state === "ok" ? "正常" : e.state === "error" ? "エラー" : e.id === "sync" ? "同期待ち" : "確認中"}</span>
                    </span>
                    <span className="block whitespace-pre-wrap break-words text-[12.5px] text-ink-2">{e.detail}</span>
                    {e.at && <span className="block text-[11.5px] text-mute">{when(e.at)}</span>}
                    {e.id === "sync" && sync && e.state !== "ok" && (
                      <button type="button" onClick={sync.run} className="mt-1.5 min-h-8 rounded-pill bg-chip px-3 text-[12px] font-semibold text-ink-2 hover:bg-chip/70">
                        今すぐ同期する
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </SheetCard>
        </Sheet>
      )}
    </>
  );
}
