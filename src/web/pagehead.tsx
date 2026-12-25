// メモ・タスク・vault の画面で共通の上の列: 画面の名前と、＋（と、必要なら設定の歯車）。
// 別々のページ。行き来は下のメニュー（広い画面は左の縦並び）とメニューの引き出しで行う。歯車は「プロジェクトとタグの設定」へ。
import { t as tr } from "./i18n";

/** 「プロジェクトとタグの設定」への歯車。上のバーの検索の右（タスク）と、各画面の見出しの右（メモ・vault）に出す */
export function SettingsGear({ size = 32 }: { size?: number }) {
  return (
    <a href="#/pj/settings" aria-label="プロジェクトとタグの設定" title="プロジェクトとタグの設定" style={{ width: size, height: size }} className="flex flex-none items-center justify-center rounded-full text-ink-2 hover:bg-chip">
      <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" /></svg>
    </a>
  );
}

/** タスクの画面（一覧・詳細）か。ここでは見出しの列が無いので、歯車を上のバーに出す */
export const isTasksScreen = (hash: string) => hash === "" || hash === "#/" || hash.startsWith("#/?") || hash.startsWith("#/todo/");

export function PageHead({ title, onPlus, plusLabel, settings }: { title: string; onPlus: () => void; plusLabel: string; settings?: boolean }) {
  return (
    <div className="flex items-center gap-1.5 px-4 pb-2 pt-3">
      <h1 className="m-0 min-w-0 flex-1 truncate text-[22px] font-bold">{tr(title)}</h1>
      <button onClick={onPlus} aria-label={plusLabel} title={plusLabel} className="flex size-8 flex-none items-center justify-center rounded-full bg-ink text-paper">
        <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      </button>
      {settings && <SettingsGear />}
    </div>
  );
}
