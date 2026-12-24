// 設定の「エージェント」: エージェント・AI アプリがメモやタスクを書くための鍵（トークン）を、ここで発行・失効する。
// トークン本体は発行した直後の一度だけ表示する（アプリには SHA-256 だけが残る）。書いた記録には、ここで付けた名前が残る。
import { useCallback, useEffect, useState } from "react";
import { Avatar, ago } from "./ui";
import { useAuthorAgents } from "./author";
import { toast } from "./touch";
import { useConfirm } from "./sheet";

interface Row {
  id: number;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}
interface Issued {
  name: string;
  token: string;
}

const field = "min-h-9 min-w-0 rounded-lg border border-line-2 bg-transparent px-2.5 text-[12.5px] outline-none";
const btn = "min-h-9 flex-none rounded-pill border border-line-2 px-3 text-[12px] text-ink-2 active:bg-chip";

/** 渡す先ごとの設定の書き方（トークンと、いまこの画面を開いている場所の URL を入れた形） */
export function snippets(origin: string, name: string, token: string) {
  const url = `${origin}/mcp`;
  return [
    { label: "Claude Code", text: `claude mcp add --transport http inkvault ${url} --header "Authorization: Bearer ${token}"` },
    { label: "MCP の設定（JSON）", text: JSON.stringify({ mcpServers: { inkvault: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2) },
    { label: "inkvault-task / inkvault-memo（別のマシン）", text: `export INKVAULT_URL=${origin}\nexport INKVAULT_TOKEN=${token}` },
    { label: "curl", text: `curl -sS -X POST ${origin}/api/agent/task.upsert -H "Authorization: Bearer ${token}" -d '{"source":"${name}","key":"k1","title":"確認してよいか？"}'` },
  ];
}

function copy(text: string) {
  void navigator.clipboard?.writeText(text).then(
    () => toast("コピーした"),
    () => toast("コピーできなかった", "error"),
  );
}

/** 設定のエージェントの一覧。顔（Hermes で設定した画像。無ければ頭文字）・名前・役割・id */
export function AgentList() {
  const agents = useAuthorAgents();
  if (!agents.length) return null;
  return (
    <div className="rounded-xl border border-line bg-panel px-3.5 py-2 text-[13px]">
      <div className="pb-1 pt-1 font-semibold">エージェント</div>
      <ul className="m-0 flex list-none flex-col p-0" aria-label="エージェントの一覧">
        {agents.map((a) => (
          <li key={a.id} className="flex min-h-14 items-center gap-3 border-b border-line last:border-b-0">
            <Avatar p={a} size={40} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-semibold">{a.name}</span>
              <span className="truncate text-[11px] text-mute">{a.role || a.id}</span>
            </span>
            <span className="flex-none text-[11px] text-mute">{a.id}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AgentTokens() {
  const { ask, node: confirmNode } = useConfirm();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);

  const load = useCallback(
    () =>
      fetch("/api/tokens")
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((b: { tokens: Row[] }) => setRows(b.tokens))
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
    [],
  );
  useEffect(() => void load(), [load]);

  const issue = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const b = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; name?: string; token?: string };
      if (!r.ok || !b.ok || !b.token) throw new Error(b.error ?? `HTTP ${r.status}`);
      setIssued({ name: b.name ?? name, token: b.token });
      setName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const doRevoke = async (row: Row) => {
    const r = await fetch(`/api/tokens/${row.id}`, { method: "DELETE" });
    if (!r.ok) setError(`失効できなかった（HTTP ${r.status}）`);
    else {
      setIssued((x) => (x && x.name === row.name ? null : x));
      await load();
    }
  };

  const revoke = (row: Row) => ask(`「${row.name}」のトークンを失効させます。このトークンを使っているエージェントは、すぐ書けなくなります。`, () => void doRevoke(row), "失効させる");

  return (
    <div className="mx-4 mt-2 flex flex-col gap-3">
      {confirmNode}
      <AgentList />
      <div className="rounded-xl border border-line bg-panel px-3.5 py-3 text-[13px]">
        <div className="font-semibold">エージェントの接続</div>
        <div className="mt-0.5 text-[11px] text-mute">
          エージェントや AI アプリが、メモ・タスクを HTTP / MCP で書くための鍵です。アプリごとに1つ発行します。書いた記録には、付けた名前が書き手として残ります。トークン本体は発行した直後にしか見られません。
        </div>
        <form
          className="mt-2.5 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !busy) void issue();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="名前（例: claude-code）" aria-label="トークンの名前" maxLength={40} autoCapitalize="none" autoCorrect="off" className={`${field} flex-1`} />
          <button type="submit" disabled={busy || !name.trim()} className={`${btn} border-ink font-bold text-ink disabled:opacity-40`}>
            発行する
          </button>
        </form>
        {error && <div className="mt-2 text-[12px] text-orange-ink">{error}</div>}
        <div className="mt-2.5 border-t border-line pt-2 text-[11px] text-mute">
          URL だけで繋ぐこともできます（OAuth）。エージェント側で URL に <code className="break-all">{location.origin}/mcp</code> を指定すると、この画面と同じ許可の画面が開き、許可するとトークンが自動で発行されて、下の一覧に並びます（例: <code>hermes mcp add inkvault --url {location.origin}/mcp --auth oauth</code>）。
        </div>
      </div>

      {issued && (
        <div className="rounded-xl border border-ink bg-panel px-3.5 py-3 text-[13px]" role="status">
          <div className="font-semibold">「{issued.name}」のトークンを発行しました</div>
          <div className="mb-2 text-[11px] text-orange-ink">この画面を閉じると、もう見られません。いま、エージェントの設定にコピーしてください。</div>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg bg-chip px-2 py-1.5 text-[11.5px]">{issued.token}</code>
            <button onClick={() => copy(issued.token)} className={btn}>
              コピー
            </button>
          </div>
          <div className="mt-3 text-[11px] font-semibold text-mute">設定の書き方（トークン入り）</div>
          {snippets(location.origin, issued.name, issued.token).map((s) => (
            <div key={s.label} className="mt-2">
              <div className="flex items-center gap-2 text-[11.5px]">
                <span className="flex-1">{s.label}</span>
                <button onClick={() => copy(s.text)} className={btn}>
                  コピー
                </button>
              </div>
              <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-chip px-2 py-1.5 text-[11px]">{s.text}</pre>
            </div>
          ))}
          <button onClick={() => setIssued(null)} className={`${btn} mt-3`}>
            控えたので閉じる
          </button>
        </div>
      )}

      <div className="rounded-xl border border-line bg-panel px-3.5 py-2 text-[13px]">
        {rows === null ? (
          <div className="py-2 text-[12px] text-mute">読み込み中…</div>
        ) : rows.length === 0 ? (
          <div className="py-2 text-[12px] text-mute">まだ発行していません。</div>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {rows.map((r) => (
              <li key={r.id} className="flex min-h-11 items-center gap-2 border-b border-line last:border-b-0">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">{r.name}</span>
                  <span className="text-[11px] text-mute">
                    {ago(r.createdAt)}に発行 ・ {r.lastUsedAt ? `最後に使った ${ago(r.lastUsedAt)}` : "まだ使っていない"}
                  </span>
                </span>
                <button onClick={() => void revoke(r)} className={btn}>
                  失効
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
