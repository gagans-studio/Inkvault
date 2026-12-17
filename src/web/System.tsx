// 設定: 一般（表示・呼び名・このアプリ） / セキュリティ / VPS（root 作業・ログイン許可）
import { useEffect, useState } from "react";
import type { Snapshot } from "../shared/types";
import { type LookPref, type ThemePref, useLook, useTheme } from "./theme";
import { Page } from "./ui";
import { getAbout } from "./identity";
import { lang, setLang, t, t as tr } from "./i18n";
import { BubbleSection, PushSection } from "./webpush";
import { RELEASE_NOTES, versionName } from "../shared/release-notes";
import { ProfileCard } from "./ProfileCard";
import { Allowlists } from "./Allowlists";
import { Security } from "./Security";
import { AgentTokens } from "./AgentTokens";



const THEMES: { id: ThemePref; label: string }[] = [
  { id: "auto", label: "自動" },
  { id: "light", label: "白" },
  { id: "dark", label: "黒" },
];

function LangPicker() {
  return (
    <div className="mx-4 mb-3 flex min-h-11 items-center gap-2 rounded-xl border border-line bg-panel px-3.5 text-[13px]">
      <span>{t("言語")}</span>
      <div className="ml-auto flex gap-1" role="radiogroup" aria-label={t("言語")}>
        {(["ja", "en"] as const).map((l) => (
          <button key={l} role="radio" aria-checked={lang === l} onClick={() => lang !== l && setLang(l)} className={`min-h-8 rounded-pill px-3 text-[12px] ${lang === l ? "bg-ink font-bold text-paper" : "border border-line-2 text-ink-2"}`}>
            {l === "ja" ? "日本語" : "English"}
          </button>
        ))}
      </div>
    </div>
  );
}

function ThemePicker() {
  const [pref, setPref] = useTheme();
  return (
    <div className="mx-4 mb-3 flex min-h-11 items-center gap-2 rounded-xl border border-line bg-panel px-3.5 text-[13px]">
      <span>{t("表示")}</span>
      <span className="text-[11px] text-mute">{pref === "auto" ? t("スマホの設定に合わせる") : ""}</span>
      <div className="ml-auto flex gap-1" role="radiogroup" aria-label="表示の色">
        {THEMES.map((t) => (
          <button key={t.id} role="radio" aria-checked={pref === t.id} onClick={() => setPref(t.id)} className={`min-h-8 rounded-pill px-3 text-xs ${pref === t.id ? "bg-ink font-bold text-paper" : "border border-line-2 text-ink-2"}`}>
            {tr(t.label)}
          </button>
        ))}
      </div>
    </div>
  );
}

const LOOKS: { id: LookPref; label: string }[] = [
  { id: "old", label: "Moss" },
  { id: "new", label: "Cobalt" },
];

/** 見た目: Moss（やわらかな緑・既定）と Cobalt（白と青のシャープな形）を切り替える */
function LookPicker() {
  const [pref, setPref] = useLook();
  return (
    <div className="mx-4 mb-3 flex min-h-11 items-center gap-2 rounded-xl border border-line bg-panel px-3.5 text-[13px]">
      <span>{t("見た目")}</span>
      <span className="text-[11px] text-mute">{pref === "new" ? t("白と青のシャープな形") : t("やわらかな緑")}</span>
      <div className="ml-auto flex gap-1" role="radiogroup" aria-label={t("見た目")}>
        {LOOKS.map((l) => (
          <button key={l.id} role="radio" aria-checked={pref === l.id} onClick={() => setPref(l.id)} className={`min-h-8 rounded-pill px-3 text-xs ${pref === l.id ? "bg-ink font-bold text-paper" : "border border-line-2 text-ink-2"}`}>
            {tr(l.label)}
          </button>
        ))}
      </div>
    </div>
  );
}

type Tab = "general" | "security" | "agents" | "vps";
export const SETTINGS_TABS: { id: Tab; label: string }[] = [
  { id: "general", label: "一般" },
  { id: "security", label: "セキュリティ" },
  { id: "agents", label: "エージェント" },
  { id: "vps", label: "VPS" },
];

/** このアプリについて: 版・開発者・ライセンス */
function AboutApp() {
  const a = getAbout();
  const row = "flex items-center justify-between gap-3 px-3.5 py-2.5";
  return (
    <section aria-label="このアプリについて" className="mx-4 divide-y divide-line rounded-xl border border-line text-[13px]">
      <div className="flex flex-col gap-2 px-3.5 py-3">
        <span className="font-bold">{a.name}</span>
        <blockquote className="m-0 font-serif text-[15px] leading-relaxed text-ink">{lang === "ja" ? "わたくしといふ現象は" : "I contain multitudes."}</blockquote>
        <cite className="font-mono text-[10.5px] not-italic text-mute">{lang === "ja" ? "宮沢賢治『春と修羅』" : "Walt Whitman, Song of Myself"}</cite>
      </div>
      <div className={row}>
        <span className="text-mute">バージョン</span>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-semibold">{versionName(a.version)}</span>
          <span className="flex-none font-mono text-[12px] text-mute">{a.version || "—"}</span>
        </span>
      </div>
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3.5 py-2.5 [&::-webkit-details-marker]:hidden">
          <span className="text-mute">{tr("リリースノート")}</span>
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true" className="flex-none text-mute transition-transform duration-200 group-open:rotate-90"><path d="M9 6l6 6-6 6" /></svg>
        </summary>
        <div className="flex flex-col gap-4 px-3.5 pb-3.5 pt-0.5">
          {RELEASE_NOTES.map((n) => (
            <section key={n.version} aria-label={n.name}>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono text-[12px] font-bold">v{n.version}</span>
                <span className="text-[13.5px] font-bold">{n.name}</span>
                <span className="ml-auto font-mono text-[10.5px] text-mute">{n.date ?? tr("開発中")}</span>
              </div>
              <ul className="m-0 mt-1 list-disc pl-4 text-[12.5px] leading-relaxed text-ink-2">
                {n.items.map((x) => <li key={x}>{x}</li>)}
              </ul>
            </section>
          ))}
        </div>
      </details>
      {a.developer && (
        <div className={row}>
          <span className="text-mute">開発者</span>
          <span>{a.developer}</span>
        </div>
      )}
      <div className={row}>
        <span className="text-mute">ライセンス</span>
        <span>{a.license}</span>
      </div>
      {a.repoUrl && (
        <a href={a.repoUrl} target="_blank" rel="noreferrer" className={`${row} text-ink-2 no-underline`}>
          <span className="text-mute">ソースコード</span>
          <span className="truncate">{a.repoUrl.replace(/^https?:\/\//, "")} ›</span>
        </a>
      )}
    </section>
  );
}

function General() {
  return (
    <div className="flex flex-col gap-3 pb-6 pt-2.5">
      <ProfileCard />
      <LookPicker />
      <ThemePicker />
      <LangPicker />
      <PushSection />
      <BubbleSection />
      <AboutApp />
    </div>
  );
}

function Section({ title }: { title: string }) {
  return <h2 className="m-0 mx-5 mt-5 text-[12px] font-semibold text-mute">{title}</h2>;
}

/** VPS: root 作業・ログイン許可 */
function VpsTab() {
  return (
    <>
      <Section title="root 作業" />
      <a href="#/root" className="mx-4 mt-2 flex min-h-11 items-center justify-between rounded-xl border border-line bg-panel px-3.5 text-[13px] text-ink no-underline">
        <span className="flex flex-col">
          <span>root 作業の承認</span>
          <span className="text-[11px] text-mute">エージェントが頼んだ VPS の root 作業を見て、パスワードで通す</span>
        </span>
        <span className="text-mute">›</span>
      </a>
      <Section title="ログイン許可" />
      <Allowlists />
    </>
  );
}

export function System({ snap }: { snap: Snapshot | null }) {
  // 左のメニューから #/settings?tab=agents のように直接開ける
  const fromHash = (): Tab => {
    const t = new URLSearchParams(location.hash.split("?")[1] ?? "").get("tab");
    return SETTINGS_TABS.some((x) => x.id === t) ? (t as Tab) : "general";
  };
  const [tab, setTab] = useState<Tab>(fromHash);
  useEffect(() => {
    const on = () => setTab(fromHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const go = (t: Tab) => {
    setTab(t);
    history.replaceState(null, "", t === "general" ? "#/settings" : `#/settings?tab=${t}`);
  };
  return (
    <Page title={t("設定")} current="#/settings">
      <div className="flex gap-1.5 overflow-x-auto px-4 pt-2.5 [scrollbar-width:none]" role="tablist">
        {SETTINGS_TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => go(t.id)} className={`min-h-9 flex-none rounded-pill px-3.5 text-xs ${tab === t.id ? "bg-ink font-bold text-paper" : "border border-line-2 text-ink-2"}`}>
            {tr(t.label)}
          </button>
        ))}
      </div>
      {tab === "security" ? (
        <Security />
      ) : tab === "agents" ? (
        <AgentTokens />
      ) : tab === "vps" ? (
        <VpsTab />
      ) : (
        <General />
      )}
    </Page>
  );
}
