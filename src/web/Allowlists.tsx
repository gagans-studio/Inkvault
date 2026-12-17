// 許可リスト: アプリを開けるログイン（VPS タブ）。書き換えは root の作業（毎回パスワード）
import { ownerProof, SecretInput, useOwnerSecret } from "./owner-auth";
import { ing, Dots } from "./dots";
import { useEffect, useState } from "react";

interface Data {
  logins: string[];
  me: string;
  rootd: boolean;
}

const field = "min-h-9 min-w-0 rounded-lg border border-line-2 bg-transparent px-2.5 text-[12.5px] outline-none";

/** パスワードを聞いて root で書き換える。結果は root 作業の記録（#/root/ID）で見る */
function SaveBar({ kind, payload, dirty, onReset }: { kind: "logins"; payload: unknown; dirty: boolean; onReset: () => void }) {
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { method, ready } = useOwnerSecret();
  if (!dirty) return null;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/root/allowlist/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [kind]: payload, ...(await ownerProof(method, secret, "許可リストを書き換える")) }),
      });
      const b = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; id?: string };
      if (!r.ok || !b.ok || !b.id) throw new Error(b.error ?? `HTTP ${r.status}`);
      location.hash = `#/root/${b.id}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSecret("");
      setBusy(false);
    }
  };
  return (
    <form
      className="mt-3 flex flex-col gap-2 border-t border-line pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready(secret) && !busy) void save();
      }}
    >
      <p className="m-0 text-[11.5px] text-orange-ink">
        root で /etc/inkvault/env を書き換え、数秒後にアプリを再起動する
      </p>
      <div className="flex gap-2">
        <div className="flex min-w-0 flex-1 items-center"><SecretInput value={secret} onChange={setSecret} className={`${field} min-h-10 w-full`} /></div>
        <button type="button" onClick={onReset} className="min-h-10 rounded-pill border border-line-2 px-3.5 text-[12.5px] text-mute">
          戻す
        </button>
        <button type="submit" disabled={busy || !ready(secret)} className="min-h-10 rounded-pill bg-ink px-4 text-[12.5px] font-semibold text-ground disabled:opacity-40">
          {busy ? ing("保存しています…") : "保存"}
        </button>
      </div>
      {error && <div className="text-[12px] text-orange-ink">{error}</div>}
    </form>
  );
}

function X({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="grid size-8 shrink-0 place-items-center rounded-full text-mute active:bg-chip">
      <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}

function Logins({ initial, me }: { initial: string[]; me: string }) {
  const [list, setList] = useState(initial);
  const [add, setAdd] = useState("");
  const dirty = list.join(",") !== initial.join(",");
  const push = () => {
    const v = add.trim();
    if (v && !list.includes(v)) setList([...list, v]);
    setAdd("");
  };
  return (
    <div className="mx-4 mt-2 rounded-xl border border-line bg-panel px-3.5 py-3 text-[13px]">
      <div className="font-semibold">アプリを開けるログイン</div>
      <div className="mb-2 text-[11px] text-mute">Tailscale のログイン名（例 name@github）。ここに無い人は、tailnet に入っていても開けない</div>
      <ul className="m-0 flex list-none flex-col p-0">
        {list.map((l) => (
          <li key={l} className="flex min-h-9 items-center gap-2 border-b border-line last:border-b-0">
            <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{l}</span>
            {l === me ? <span className="text-[11px] text-mute">あなた</span> : <X onClick={() => setList(list.filter((x) => x !== l))} label={`${l} を外す`} />}
          </li>
        ))}
      </ul>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          push();
        }}
      >
        <input value={add} onChange={(e) => setAdd(e.target.value)} placeholder="name@github" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-label="加えるログイン" className={`${field} flex-1 font-mono`} />
        <button type="submit" disabled={!add.trim()} className="min-h-9 rounded-pill border border-line-2 px-3.5 text-[12.5px] disabled:opacity-40">
          加える
        </button>
      </form>
      <SaveBar kind="logins" payload={list} dirty={dirty} onReset={() => setList(initial)} />
    </div>
  );
}


/** 許可リストを1度だけ読む（エージェントのカードごとに読み直さない）。保存すると root 作業の画面へ移るので、使い回してよい */
let cached: Promise<Data> | null = null;
function loadAllowlists(): Promise<Data> {
  cached ??= fetch("/api/root/allowlists")
    .then(async (r) => {
      if (r.status === 403) throw new Error("Tailscale の入口から開いたときだけ見られる");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as Data;
    })
    .catch((e) => {
      cached = null;
      throw e;
    });
  return cached;
}

/** VPS タブ: アプリを開けるログイン */
export function Allowlists() {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadAllowlists().then(setD).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (error) return <div className="mx-5 mt-2 text-[12px] text-mute">{error}</div>;
  if (!d) return <div className="mx-5 mt-2 text-[12px] text-mute">読み込んでいます<Dots /></div>;
  return (
    <>
      {!d.rootd && <div className="mx-5 mt-2 text-[12px] text-orange-ink">inkvault-rootd が使えないので、見るだけ（変えるには setup.sh の root 作業の部品が要る）</div>}
      <Logins initial={d.logins} me={d.me} />
    </>
  );
}
