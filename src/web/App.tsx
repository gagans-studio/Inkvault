import { lazy, Suspense, useEffect, useState } from "react";
import { useSnapshot } from "./api";
import { TaskMenu } from "./taskmenu";
import { MemoMenu, VaultMenu } from "./pjmenus";
import { PhotoMenu } from "./photo-menu";
import { TopBar } from "./topbar";
import { useStale } from "./version";
import { Toaster } from "./touch";
import { Loader } from "./loading";
import { cardPath } from "../shared/card-path";
import { useAbout } from "./identity";
import type { Snapshot } from "../shared/types";

// メモはエディタ（CodeMirror）が大きいので、開いたときに読み込む
// ホームに要らない画面は、最初の読み込みから外す（起動のスクリプトを軽くする）。表示のあと手すきに先読みする
const loadReport = () => import("./Report");
const Report = lazy(() => loadReport().then((m) => ({ default: m.Report })));
const loadSearch = () => import("./Search");
const Search = lazy(() => loadSearch().then((m) => ({ default: m.Search })));
const loadShare = () => import("./Share");
const Share = lazy(() => loadShare().then((m) => ({ default: m.Share })));
const loadSystem = () => import("./System");
const System = lazy(() => loadSystem().then((m) => ({ default: m.System })));
const loadWelcome = () => import("./Welcome");
const Welcome = lazy(() => loadWelcome().then((m) => ({ default: m.Welcome })));
const PRELOAD = [loadReport, loadSearch, loadShare, loadSystem, loadWelcome, () => import("./MemoPage"), () => import("./Projects"), () => import("./AppTasks"), () => import("./Memos")];
const TasksScreen = lazy(() => import("./AppTasks").then((m) => ({ default: m.TasksScreen })));
const VaultPage = lazy(() => import("./Vault").then((m) => ({ default: m.VaultPage })));
const MemoListPage = lazy(() => import("./Memos").then((m) => ({ default: m.MemoListPage })));
const PjSettings = lazy(() => import("./Projects").then((m) => ({ default: m.PjSettings })));
const Calendar = lazy(() => import("./Calendar").then((m) => ({ default: m.Calendar })));
const Habits = lazy(() => import("./Habits").then((m) => ({ default: m.Habits })));
const AgentPage = lazy(() => import("./Agent").then((m) => ({ default: m.AgentPage })));
const ChatPage = lazy(() => import("./Chat").then((m) => ({ default: m.ChatPage })));
const Stats = lazy(() => import("./Stats").then((m) => ({ default: m.Stats })));
const ProjectPage = lazy(() => import("./Projects").then((m) => ({ default: m.ProjectPage })));
const loading = <Loader />;

function useHash() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/");
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash;
}

/** 開いている間に新しい版が出たら、上に小さく出す（押すと読み込み直す） */
function UpdateBar() {
  const stale = useStale();
  if (!stale) return null;
  return (
    <button onClick={() => location.reload()} className="rounded-pill bg-ink px-4 py-2 text-[12.5px] font-semibold text-paper shadow-lg">
      新しい版があります — 押して更新
    </button>
  );
}

/** 上に出す帯（新しい版）。重なったら縦に並べる */
function TopBars() {
  return (
    <div className="pointer-events-none fixed left-1/2 top-[max(env(safe-area-inset-top),8px)] z-50 flex -translate-x-1/2 flex-col items-center gap-1.5 [&>*]:pointer-events-auto">
      <UpdateBar />
    </div>
  );
}

export function App() {
  // 最初の表示が済んだら、手すきのときに残りの画面を順に先読みする（開くときに待たせない）
  useEffect(() => {
    let alive = true;
    const run = async () => {
      for (const load of PRELOAD) {
        if (!alive) return;
        await load().catch(() => {});
      }
    };
    const idle = (cb: () => void) => ("requestIdleCallback" in window ? requestIdleCallback(cb, { timeout: 4000 }) : setTimeout(cb, 1500));
    const t = setTimeout(() => idle(() => void run()), 1200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, []);
  return (
    <>
      <TopBars />
      <Toaster />
      <Suspense fallback={loading}>
        <Routes />
      </Suspense>
      <TaskMenu />
      <MemoMenu />
      <VaultMenu />
      <PhotoMenu />
    </>
  );
}

function Routes() {
  const hash = useHash();
  const { snap, online } = useSnapshot();
  if (useAbout().setupDone === false) return <Welcome />;
  // 上のバー + 本文。バーの高さ（--topbar-h）の分だけ本文が縮む。キーボードが開いている間は畳む
  return (
    <div className="gh-app flex flex-col">
      <div className="kbd-fold flex-none">
        <TopBar online={online} />
      </div>
      <div className="relative min-h-0 flex-1">
        <Page hash={hash} snap={snap} online={online} />
      </div>
    </div>
  );
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 古いカードのリンクを、履歴に残さず今の行き先に置き換える */
function LegacyCardLink({ to }: { to: string }) {
  useEffect(() => {
    location.replace(to);
  }, [to]);
  return <Loader />;
}

function Page({ hash, snap, online }: { hash: string; snap: Snapshot | null; online: boolean }) {
  // カードの画面は廃止した。古い通知・リンク（#/card/…）は、そのタスクの詳細へ移す
  if (hash.startsWith("#/card/")) return <LegacyCardLink to={cardPath(safeDecode(hash.slice("#/card/".length)))} />;
  if (hash === "#/report") return <Report snap={snap} />;
  const share = hash.match(/^#\/share\/([0-9a-f]{24}|error)/);
  if (share) return <Share id={share[1]} />;
  if (hash.startsWith("#/search")) return <Search snap={snap} />;
  // プロジェクトの一覧画面は廃止した。古いリンク（#/pj）は設定に落とす
  if (hash === "#/pj" || hash.startsWith("#/pj?") || hash === "#/pj/settings") return <Suspense fallback={loading}><PjSettings /></Suspense>;
  const pj = hash.match(/^#\/pj\/([0-9]{1,15})(?:\?|$)/);
  if (pj) return <Suspense fallback={loading}><ProjectPage key={pj[1]} snap={snap} id={Number(pj[1])} /></Suspense>;
  // 最初の画面はタスク（#/）。#/todos は古いリンク用
  if (hash === "#/" || hash === "" || hash.startsWith("#/?") || hash === "#/todos" || hash.startsWith("#/todos?")) return <Suspense fallback={loading}><TasksScreen snap={snap} id={null} /></Suspense>;
  const todo = hash.match(/^#\/todo\/(-?[0-9]{1,18})(?:\?|$)/);
  if (todo) return <Suspense fallback={loading}><TasksScreen snap={snap} id={Number(todo[1])} /></Suspense>;
  if (hash === "#/memos" || hash.startsWith("#/memos?")) return <Suspense fallback={loading}><MemoListPage /></Suspense>;
  const memo = hash.match(/^#\/memo\/(new|-?[0-9]{1,18})(?:\?|$)/);
  if (memo) return <Suspense fallback={loading}><MemoListPage open={memo[1] === "new" ? "new" : Number(memo[1])} /></Suspense>;
  const vaultRoute = hash.match(/^#\/vault(?:\/(new|[0-9]{1,15}))?(?:\?(.*))?$/);
  if (vaultRoute) return <Suspense fallback={loading}><VaultPage open={vaultRoute[1] === undefined ? undefined : vaultRoute[1] === "new" ? "new" : Number(vaultRoute[1])} query={new URLSearchParams(vaultRoute[2] ?? "")} /></Suspense>;
  if (hash === "#/calendar") return <Suspense fallback={loading}><Calendar /></Suspense>;
  if (hash === "#/habits") return <Suspense fallback={loading}><Habits /></Suspense>;
  if (hash === "#/agent") return <Suspense fallback={loading}><AgentPage /></Suspense>;
  if (hash === "#/chat") return <Suspense fallback={loading}><ChatPage /></Suspense>;
  if (hash === "#/stats") return <Suspense fallback={loading}><Stats /></Suspense>;
  // システムは「設定」になった（#/system は古いリンク用）
  if (hash === "#/settings" || hash.startsWith("#/settings?") || hash === "#/system") return <System snap={snap} />;
  return <Suspense fallback={loading}><TasksScreen snap={snap} id={null} /></Suspense>;
}
