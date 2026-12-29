// agent の「話す相手」の選び方。顔を大きく、名前を大きな文字で見せる（タイポグラフィック）。
// 選んだ相手は反転、そのタスクを立ち上げた相手には「立てた人」の印。
import { creatorAgent } from "./chat-last";
import { authorProfile, useAuthorAgents } from "./author";
import { Avatar } from "./ui";

type Agent = { id: string; name: string };

export function AgentPicker({ agents, selected, creator, onPick }: { agents: Agent[]; selected: string | null; creator?: string; onPick: (id: string) => void }) {
  const list = useAuthorAgents();
  const maker = creatorAgent(creator, agents.map((a) => a.id));
  return (
    <ul role="listbox" aria-label="話す相手" className="m-0 grid min-h-0 flex-1 list-none grid-cols-2 content-start gap-2.5 overflow-y-auto overscroll-contain p-0.5 pb-2">
      {agents.map((a) => {
        const p = authorProfile(list, a.id);
        const on = a.id === selected;
        return (
          <li key={a.id} role="option" aria-selected={on} className="min-w-0">
            <button
              onClick={() => onPick(a.id)}
              className={`group relative flex min-h-[148px] w-full flex-col items-start justify-between overflow-hidden rounded-2xl border p-3 text-left transition-colors ${on ? "border-ink bg-ink text-paper" : "border-line-2 bg-paper text-ink hover:border-ink"}`}
            >
              {/* 背景に、頭文字を大きく薄く（その人の色） */}
              <span aria-hidden="true" className="pointer-events-none absolute -bottom-5 -right-1 select-none text-[104px] font-black leading-none opacity-[0.1]" style={{ color: on ? "currentColor" : p.color }}>
                {p.initial}
              </span>
              <span className="relative flex w-full items-start justify-between gap-2">
                <Avatar p={p} size={68} alive={false} />
                {on ? (
                  <span className="rounded-full bg-paper px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-widest text-ink">選択中</span>
                ) : (
                  a.id === maker && <span className="rounded-full border border-line-2 px-2 py-0.5 text-[10.5px] font-semibold tracking-wide text-mute">立てた人</span>
                )}
              </span>
              <span className="relative mt-3 block min-w-0 max-w-full">
                <span className="block truncate text-[22px] font-extrabold leading-none tracking-tight">{a.name || p.name}</span>
                {p.role && <span className={`mt-1.5 line-clamp-2 block break-words text-[10.5px] font-semibold uppercase leading-snug tracking-[0.14em] ${on ? "text-paper/70" : "text-mute"}`}>{p.role}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
