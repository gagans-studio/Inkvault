// 設定の「セキュリティ」: メモの E2EE & Lock（メモパスワード・指紋・顔での開錠）。
// パスワードはこの端末の中だけで使い、サーバーには送らない。
import { useEffect, useState } from "react";
import { ing } from "./dots";
import { useConfirm } from "./sheet";
import { t } from "./i18n";
import { KeySettings, enrollMemoBiometric, memoErrorText, removeMemoBiometric } from "./SecretMemo";
import { biometricUnlockSupport, isNativeCred, nativeAvailable, nativeOutdated, prfUsable } from "./memo-prf";
import * as vault from "./memo-vault";
import type { Keyring, PrfWrap } from "../shared/memo-crypto";
import { biometricLabel, hasNativeBiometric } from "./owner-auth";

const field = "min-h-10 w-full rounded-lg border border-line-2 bg-transparent px-2.5 text-[13px] outline-none";
const card = "mx-4 flex flex-col gap-2.5 rounded-xl border border-line px-3.5 py-3 text-[13px]";
const primary = "min-h-10 rounded-pill bg-ink px-4 text-[12.5px] font-semibold text-ground disabled:opacity-40";

function H({ children }: { children: string }) {
  return <h2 className="m-0 mx-5 mt-5 text-[12px] font-semibold text-mute">{t(children)}</h2>;
}

function Toggle({ label, note, checked, disabled, onChange }: { label: string; note: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={`flex items-start gap-2.5 py-1 ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-1 size-4 flex-none" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold">{label}</span>
        <span className="text-[11.5px] text-mute">{note}</span>
      </span>
    </label>
  );
}

/** 生体認証（指紋・顔）: この端末の指紋・顔で E2EE & Lock のメモを開けるようにする */
function Biometrics() {
  const { ask, node: confirmNode } = useConfirm();
  const bio = biometricLabel();
  const [ring, setRing] = useState<Keyring | null | undefined>(undefined);
  const [memoSupport, setMemoSupport] = useState<boolean | null>(null);
  const reloadRing = () => vault.loadKeyring().then((s) => setRing(s.keyring), () => setRing(null));
  useEffect(() => {
    void reloadRing();
    void biometricUnlockSupport().then(setMemoSupport);
  }, []);
  const wraps = ring?.wraps.filter((w): w is PrfWrap => w.kind === "prf") ?? [];
  const memoHereWraps = wraps.filter((w) => prfUsable(w.credId));
  const memoHere = memoHereWraps.length > 0;
  const [wantMemo, setWantMemo] = useState(false);
  const [memoPw, setMemoPw] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<{ ok: boolean; text: string }[]>([]);

  const memoBlock = nativeOutdated()
    ? "この APK は対応していない。APK を新しい版に入れ替える"
    : memoSupport === false
      ? nativeAvailable() || hasNativeBiometric()
        ? "この端末では使えない。メモはメモパスワードで開く"
        : "このブラウザはパスキーの PRF（鍵の元になる値を返す機能）に対応していないので使えない。メモはメモパスワードで開く"
      : ring === undefined
        ? "読み込んでいます…"
        : ring === null
          ? "まだ E2EE & Lock を使っていない（メモの右上のメニューから始める）"
          : null;
  const memoNote = memoBlock ?? (memoHere ? `E2EE & Lock のメモを、この端末の${bio}で開ける` : "まだ登録していない。チェックして、下のボタンで登録する");
  const pendingMemo = wantMemo && !memoHere && !memoBlock;

  const onMemo = (on: boolean) => {
    setMsgs([]);
    if (on) return setWantMemo(true);
    setWantMemo(false);
    if (!memoHere) return;
    const names = memoHereWraps.map((w) => `「${w.label || "パスキー"}」`).join("");
    ask(`${names}の指紋・顔での開錠をやめます（メモはメモパスワードで開けます）。`, () => void offMemo(), "やめる");
  };
  const offMemo = async () => {
    setBusy("memo-off");
    try {
      for (const w of memoHereWraps) await removeMemoBiometric(w.credId);
      setMsgs([{ ok: true, text: "E2EE & Lock の指紋・顔での開錠をやめた" }]);
    } catch (e) {
      setMsgs([{ ok: false, text: `E2EE & Lock: ${memoErrorText(e)}` }]);
    } finally {
      setBusy(null);
      await reloadRing();
    }
  };
  const register = async () => {
    setBusy("add");
    setMsgs([]);
    try {
      await enrollMemoBiometric(memoPw);
      setWantMemo(false);
      setMsgs([{ ok: true, text: "E2EE & Lock: 登録した。メモを指紋・顔で開ける" }]);
    } catch (e) {
      setMsgs([{ ok: false, text: `E2EE & Lock: ${memoErrorText(e)}` }]);
    }
    await reloadRing();
    setMemoPw("");
    setBusy(null);
  };
  const removeMemo = (w: PrfWrap) => ask(`「${w.label || "パスキー"}」の指紋・顔での開錠をやめます。`, () => void doRemoveMemo(w), "やめる");
  const doRemoveMemo = async (w: PrfWrap) => {
    setBusy(w.credId);
    setMsgs([]);
    try {
      await removeMemoBiometric(w.credId);
    } catch (e) {
      setMsgs([{ ok: false, text: `E2EE & Lock: ${memoErrorText(e)}` }]);
    } finally {
      setBusy(null);
      await reloadRing();
    }
  };

  return (
    <section className={card} aria-label={t("生体認証")}>
      {confirmNode}
      <p className="m-0 text-[11.5px] text-mute">この端末の{bio}で、E2EE &amp; Lock のメモを開けるようにする。端末ごとの設定で、ほかの端末は変わらない</p>
      <Toggle label={t("E2EE & Lock の開錠に使う")} note={memoNote} checked={memoHere || pendingMemo} disabled={!!memoBlock || !!busy} onChange={onMemo} />
      {pendingMemo && (
        <form
          className="flex flex-col gap-2 border-t border-line pt-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && memoPw) void register();
          }}
        >
          <input type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} value={memoPw} onChange={(e) => setMemoPw(e.target.value)} aria-label="メモパスワード" placeholder="メモパスワード" className={field} />
          <button type="submit" disabled={!!busy || !memoPw} className={primary}>
            {busy === "add" ? ing("登録しています…") : `この端末の${bio}を登録する`}
          </button>
        </form>
      )}
      {msgs.map((m, i) => (
        <div key={i} className={`text-[12px] ${m.ok ? "text-lime-ink" : "text-orange-ink"}`} role={m.ok ? "status" : "alert"}>
          {m.text}
        </div>
      ))}
      {wraps.length > 0 && (
        <details className="border-t border-line pt-2">
          <summary className="min-h-7 cursor-pointer text-[12.5px] font-semibold text-ink-2">{t("登録済みの鍵（ほかの端末も）")}</summary>
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {wraps.map((w) => (
              <li key={w.credId} className="flex items-center gap-2 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">
                    {w.label || "パスキー"}
                    {isNativeCred(w.credId) && prfUsable(w.credId) && <span className="ml-1.5 rounded-pill bg-lime-soft px-1.5 py-0.5 text-[10.5px] text-lime-ink">この端末</span>}
                  </span>
                  <span className="text-[11px] text-mute">E2EE &amp; Lock の開錠 · {isNativeCred(w.credId) ? "Android の生体認証" : "パスキー（PRF）"}{prfUsable(w.credId) ? "" : " · この端末では使えない"}</span>
                </span>
                <button type="button" disabled={!!busy} onClick={() => removeMemo(w)} className="min-h-9 rounded-pill border border-line-2 px-3 text-[12px] text-ink-2 disabled:opacity-40">
                  {busy === w.credId ? ing("…") : "外す"}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function Security() {
  return (
    <div className="flex flex-col pb-8 pt-1">
      <H>生体認証</H>
      <Biometrics />
      <H>メモパスワード</H>
      <p className="m-0 mx-5 mb-2 mt-1 text-[11.5px] text-mute">E2EE &amp; Lock の鍵。この端末の中だけで使い、サーバーには送らない</p>
      <div className="flex flex-col gap-2">
        <details className={card}>
          <summary className="min-h-7 cursor-pointer font-semibold">{t("メモパスワード（E2EE & Lock）")}</summary>
          <KeySettings />
        </details>
      </div>
    </div>
  );
}
